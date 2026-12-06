package sfu

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/txhy/sfu/internal/config"
)

func TestGrantIgnoresAStaleSnapshotAndAClosedRoom(t *testing.T) {
	cfg := config.DefaultConfig()
	cfg.Admission.InternalToken = "tok"
	cfg.Admission.Secret = "secret-at-least-long-enough"
	server := NewServer(cfg)
	httpSrv := httptest.NewServer(server.Handler())
	t.Cleanup(func() {
		httpSrv.Close()
		server.Close()
	})

	applied, stale, present := pushGrant(t, httpSrv.URL, "room-a", 1)
	if !applied || stale || present {
		t.Fatalf("first = applied %v stale %v present %v", applied, stale, present)
	}
	applied, stale, present = pushGrant(t, httpSrv.URL, "room-a", 2)
	if !applied || stale || present {
		t.Fatalf("second = applied %v stale %v present %v", applied, stale, present)
	}
	applied, stale, present = pushGrant(t, httpSrv.URL, "room-a", 1)
	if applied || !stale {
		t.Fatalf("replay = applied %v stale %v", applied, stale)
	}

	req, _ := http.NewRequest(http.MethodPost, httpSrv.URL+"/internal/rooms/room-a/close", bytes.NewReader(nil))
	req.Header.Set("X-Flow-Internal", "tok")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	applied, stale, present = pushGrant(t, httpSrv.URL, "room-a", 3)
	if !applied || stale || present {
		t.Fatalf("after close = applied %v stale %v present %v", applied, stale, present)
	}
	server.admitMu.Lock()
	_, kept := server.grants["room-a"]
	server.admitMu.Unlock()
	if kept {
		t.Fatal("a grant was stored for an ended room")
	}
}

func pushGrant(t *testing.T, base, room string, gen int64) (applied, stale, present bool) {
	t.Helper()
	body, _ := json.Marshal(map[string]any{
		"mode": "hosted", "floorParticipantId": 7, "floorGen": gen,
		"screenParticipantId": nil, "screenGen": 0,
	})
	req, err := http.NewRequest(http.MethodPost, base+"/internal/rooms/"+room+"/grant", bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Flow-Internal", "tok")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("status %d", res.StatusCode)
	}
	var payload struct {
		Applied bool `json:"applied"`
		Stale   bool `json:"stale"`
		Present bool `json:"present"`
	}
	if err := json.NewDecoder(res.Body).Decode(&payload); err != nil {
		t.Fatal(err)
	}
	return payload.Applied, payload.Stale, payload.Present
}
