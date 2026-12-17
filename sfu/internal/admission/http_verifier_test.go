package admission

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestHTTPVerifierMatchesControlPlaneContract(t *testing.T) {
	var method, path, token, body string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		method = r.Method
		path = r.URL.Path
		token = r.Header.Get("X-Flow-Internal")
		raw, _ := io.ReadAll(r.Body)
		body = string(raw)
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"allow":true,"gen":4,"pid":7,"room":"123456789"}`)
	}))
	t.Cleanup(srv.Close)

	decision, err := (&HTTPVerifier{BaseURL: srv.URL, InternalToken: "internal-token"}).Verify(
		context.Background(), "v1.ticket-body.mac", Claims{})
	if err != nil {
		t.Fatal(err)
	}
	if decision.Gen != 4 {
		t.Fatalf("gen = %d", decision.Gen)
	}
	if decision.Grant != nil {
		t.Fatal("a verify without a mode must not invent a grant")
	}
	if method != http.MethodPost || path != "/internal/sfu/admissions/verify" {
		t.Fatalf("request = %s %s", method, path)
	}
	if token != "internal-token" {
		t.Fatalf("token = %q", token)
	}
	if !strings.Contains(body, `"ticket":"v1.ticket-body.mac"`) {
		t.Fatalf("body = %s", body)
	}
}

func TestHTTPVerifierRejectsDenyShapes(t *testing.T) {
	cases := []string{
		`{"allow":false,"gen":4}`,
		`{"allow":true,"gen":0}`,
		`{"allow":true}`,
		`not-json`,
	}
	for _, payload := range cases {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusOK)
			_, _ = io.WriteString(w, payload)
		}))
		_, err := (&HTTPVerifier{BaseURL: srv.URL, InternalToken: "t"}).Verify(context.Background(), "v1.a.b", Claims{})
		srv.Close()
		if err == nil {
			t.Fatalf("payload %s was accepted", payload)
		}
	}

	denied := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "no", http.StatusForbidden)
	}))
	defer denied.Close()
	if _, err := (&HTTPVerifier{BaseURL: denied.URL, InternalToken: "t"}).Verify(context.Background(), "v1.a.b", Claims{}); err == nil {
		t.Fatal("403 was accepted")
	}
}

func TestNoteOwnerRequiresCurrentConnectionAndExplicitAuthorization(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, err := io.ReadAll(r.Body)
		if err != nil || r.Method != "POST" || r.URL.Path != "/internal/sfu/notes/owner" ||
			r.Header.Get("X-Flow-Internal") != "internal-test" ||
			r.Header.Get("Content-Type") != "application/json" {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		switch string(body) {
		case `{"gen":3,"pid":12,"room":"42"}`:
			w.WriteHeader(http.StatusNoContent)
		case `{"gen":4,"pid":12,"room":"42"}`:
			w.WriteHeader(http.StatusOK)
		default:
			w.WriteHeader(http.StatusForbidden)
		}
	}))
	defer server.Close()
	control := &HTTPVerifier{BaseURL: server.URL, InternalToken: "internal-test"}
	if !control.CanHostNotes("42", 12, 3) || control.CanHostNotes("42", 12, 4) ||
		control.CanHostNotes("other", 12, 3) || control.CanHostNotes("42", 12, 0) {
		t.Fatal("owner or generation was not verified")
	}
	control.InternalToken = ""
	if control.CanHostNotes("42", 12, 3) {
		t.Fatal("missing token")
	}
}
