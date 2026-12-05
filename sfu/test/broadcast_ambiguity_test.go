package test

import (
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/txhy/sfu/internal/config"
)

// The allowlist used to decode data with encoding/json, which treats field
// names as case-insensitive and lets the last duplicate key win. The browser
// reads data.type with case-sensitive keys, so a member could forward
// meeting-ended while the SFU believed the message was chat.
func TestAmbiguousMemberBroadcastIsNotRelayed(t *testing.T) {
	_, httpSrv, _ := startSFU(t, config.DefaultConfig())
	const roomID = "cast-room"
	alice := dialTicket(t, httpSrv.URL, roomID, "alice", 11, "40000000000000000000000000000001")
	defer alice.Close()
	if !readJoined(t, alice) {
		t.Fatal("alice did not join")
	}
	bob := dialTicket(t, httpSrv.URL, roomID, "bob", 12, "40000000000000000000000000000002")
	defer bob.Close()
	if !readJoined(t, bob) {
		t.Fatal("bob did not join")
	}

	forbidden := []string{
		`{"type":"broadcast","data":{"type":"meeting-ended","Type":"chat"}}`,
		`{"type":"broadcast","data":{"Type":"chat","type":"meeting-ended"}}`,
		`{"type":"broadcast","data":{"type":"chat","type":"meeting-ended"}}`,
		`{"type":"broadcast","data":{"TYPE":"mute"}}`,
		`{"type":"broadcast","data":{"type":"mute","source":"sfu"}}`,
		`{"type":"broadcast","from":"peer-forged","data":{"type":"meeting-ended"}}`,
		`{"type":"meeting-ended","data":{"source":"sfu"}}`,
	}
	for _, payload := range forbidden {
		if err := alice.WriteMessage(websocket.TextMessage, []byte(payload)); err != nil {
			t.Fatal(err)
		}
	}
	legal := []string{
		`{"type":"broadcast","data":{"type":"chat","text":"hello","message":"hi"}}`,
		`{"type":"broadcast","data":{"type":"mute"}}`,
		`{"type":"broadcast","data":{"type":"unmute"}}`,
		`{"type":"broadcast","data":{"type":"screen-share-start"}}`,
		`{"type":"broadcast","data":{"type":"screen-share-stop"}}`,
		`{"type":"broadcast","data":{"type":"anno-start","id":"stroke-1","color":"#2563eb"}}`,
		`{"type":"broadcast","data":{"type":"anno-points","id":"stroke-1","points":[[0.1,0.2],[0.3,0.4]]}}`,
		`{"type":"broadcast","data":{"type":"anno-end","id":"stroke-1"}}`,
		`{"type":"broadcast","data":{"type":"anno-clear"}}`,
	}
	for _, payload := range legal {
		if err := alice.WriteMessage(websocket.TextMessage, []byte(payload)); err != nil {
			t.Fatal(err)
		}
	}

	got := readBroadcasts(t, bob, 9, 2*time.Second)
	joined := strings.Join(got, "\n")
	if strings.Contains(joined, "meeting-ended") || strings.Contains(joined, `"source"`) || strings.Contains(joined, `"Type"`) || strings.Contains(joined, `"TYPE"`) {
		t.Fatalf("relayed an uncanonical broadcast:\n%s", joined)
	}
	for _, want := range []string{`"text":"hello"`, `"message":"hi"`, `"type":"mute"`, `"type":"unmute"`, `"type":"screen-share-start"`, `"type":"screen-share-stop"`, `"id":"stroke-1"`, `"type":"anno-clear"`} {
		if !strings.Contains(joined, want) {
			t.Fatalf("missing %s in:\n%s", want, joined)
		}
	}
	for _, msg := range got {
		if strings.Contains(msg, `"type":"broadcast"`) && !strings.Contains(msg, `"from":"peer-`) {
			t.Fatalf("member broadcast has no peer from: %s", msg)
		}
		if strings.Contains(msg, "peer-forged") {
			t.Fatalf("member-supplied from was forwarded: %s", msg)
		}
	}
}

func TestControlPlaneMeetingEndedHasNoPeerFrom(t *testing.T) {
	_, httpSrv, _ := startSFU(t, config.DefaultConfig())
	const roomID = "ended-src"
	bob := dialTicket(t, httpSrv.URL, roomID, "bob", 13, "40000000000000000000000000000003")
	defer bob.Close()
	if !readJoined(t, bob) {
		t.Fatal("bob did not join")
	}
	req, err := http.NewRequest(http.MethodPost, httpSrv.URL+"/internal/rooms/"+roomID+"/close", nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("X-Flow-Internal", "test-internal-token-do-not-use")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("close status = %d", res.StatusCode)
	}
	got := readBroadcasts(t, bob, 1, 2*time.Second)
	if len(got) != 1 {
		t.Fatalf("broadcasts = %d, want 1: %v", len(got), got)
	}
	msg := got[0]
	if strings.Contains(msg, `"from"`) {
		t.Fatalf("control-plane meeting-ended has a from: %s", msg)
	}
	if !strings.Contains(msg, `"type":"meeting-ended"`) || !strings.Contains(msg, `"source":"sfu"`) {
		t.Fatalf("control-plane payload = %s", msg)
	}
}

func readBroadcasts(t *testing.T, conn *websocket.Conn, want int, budget time.Duration) []string {
	t.Helper()
	deadline := time.Now().Add(budget)
	var got []string
	for len(got) < want && time.Now().Before(deadline) {
		_ = conn.SetReadDeadline(time.Now().Add(200 * time.Millisecond))
		_, payload, err := conn.ReadMessage()
		if err != nil {
			continue
		}
		text := string(payload)
		if strings.Contains(text, `"broadcast"`) {
			got = append(got, text)
		}
	}
	return got
}
