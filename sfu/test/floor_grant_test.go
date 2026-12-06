package test

import (
	"bytes"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/pion/webrtc/v4"
)

func TestHostedFloorForwardsOnlyTheHolder(t *testing.T) {
	_, httpSrv, _ := startSFU(t, nil)
	wsBase := "ws" + strings.TrimPrefix(httpSrv.URL, "http")
	const roomID = "floor-room"

	alice := newTestClient(t, wsBase, roomID, "alice")
	defer alice.close()
	bob := newTestClient(t, wsBase, roomID, "bob")
	defer bob.close()
	carol := newTestClient(t, wsBase, roomID, "carol")
	defer carol.close()
	alice.awaitJoined(5 * time.Second)
	bob.awaitJoined(5 * time.Second)
	carol.awaitJoined(5 * time.Second)

	if _, err := carol.pc.AddTransceiverFromKind(webrtc.RTPCodecTypeAudio, webrtc.RTPTransceiverInit{
		Direction: webrtc.RTPTransceiverDirectionRecvonly,
	}); err != nil {
		t.Fatal(err)
	}
	carol.offer()
	waitForConnection(t, carol, 10*time.Second)

	applied, stale := postGrant(t, httpSrv.URL, roomID, alice.pid, 1, 0, 0)
	if !applied || stale {
		t.Fatalf("grant alice applied=%v stale=%v", applied, stale)
	}

	alice.startPublishing()
	alice.offer()
	waitForConnection(t, alice, 10*time.Second)
	bob.startPublishing()
	bob.offer()
	waitForConnection(t, bob, 10*time.Second)

	var got *webrtc.TrackRemote
	select {
	case got = <-carol.trackCh:
	case <-time.After(8 * time.Second):
		t.Fatal("carol received no audio")
	}
	if got.StreamID() != alice.id {
		t.Fatalf("carol got %s, want alice %s", got.StreamID(), alice.id)
	}
	select {
	case extra := <-carol.trackCh:
		t.Fatalf("carol also got %s", extra.StreamID())
	case <-time.After(600 * time.Millisecond):
	}
	if n := packetsWithin(got, 400*time.Millisecond); n == 0 {
		t.Fatal("carol got alice's track but no packets")
	}

	published, subscriptions := roomMedia(t, httpSrv.URL, roomID)
	if published != 2 {
		t.Fatalf("published = %d, want alice and bob", published)
	}
	if subscriptions != 2 {
		t.Fatalf("subscriptions = %d, want bob and carol on alice only", subscriptions)
	}

	applied, stale = postGrant(t, httpSrv.URL, roomID, bob.pid, 2, 0, 0)
	if !applied || stale {
		t.Fatalf("grant bob applied=%v stale=%v", applied, stale)
	}
	replayed, stale := postGrant(t, httpSrv.URL, roomID, alice.pid, 1, 0, 0)
	if replayed || !stale {
		t.Fatalf("replayed old grant applied=%v stale=%v", replayed, stale)
	}

	var bobs *webrtc.TrackRemote
	select {
	case bobs = <-carol.trackCh:
	case <-time.After(8 * time.Second):
		t.Fatal("carol did not receive bob after the transfer")
	}
	if bobs.StreamID() != bob.id {
		t.Fatalf("after transfer carol got %s, want bob %s", bobs.StreamID(), bob.id)
	}
	if n := packetsWithin(bobs, 500*time.Millisecond); n < 5 {
		t.Fatalf("bob forwarded %d packets after the transfer", n)
	}
	if n := packetsWithin(got, 400*time.Millisecond); n > 2 {
		t.Fatalf("alice still forwarded %d packets after the floor moved", n)
	}
	_, subscriptions = roomMedia(t, httpSrv.URL, roomID)
	if subscriptions != 2 {
		t.Fatalf("subscriptions after transfer = %d, want bob only", subscriptions)
	}
}

func postGrant(t *testing.T, base, room string, audio int64, audioGen, screen int64, screenGen int64) (applied, stale bool) {
	t.Helper()
	body, _ := json.Marshal(map[string]any{
		"mode":                "hosted",
		"floorParticipantId":  audio,
		"floorGen":            audioGen,
		"screenParticipantId": screen,
		"screenGen":           screenGen,
	})
	if screen == 0 {
		body, _ = json.Marshal(map[string]any{
			"mode":                "hosted",
			"floorParticipantId":  audio,
			"floorGen":            audioGen,
			"screenParticipantId": nil,
			"screenGen":           screenGen,
		})
	}
	req, err := http.NewRequest(http.MethodPost, base+"/internal/rooms/"+room+"/grant", bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Flow-Internal", "test-internal-token-do-not-use")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("grant status %d", res.StatusCode)
	}
	var payload struct {
		Applied bool `json:"applied"`
		Stale   bool `json:"stale"`
	}
	if err := json.NewDecoder(res.Body).Decode(&payload); err != nil {
		t.Fatal(err)
	}
	return payload.Applied, payload.Stale
}

func roomMedia(t *testing.T, base, room string) (published, subscriptions int) {
	t.Helper()
	req, err := http.NewRequest(http.MethodGet, base+"/internal/rooms/"+room, nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("X-Flow-Internal", "test-internal-token-do-not-use")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var payload struct {
		Published     int `json:"published"`
		Subscriptions int `json:"subscriptions"`
	}
	if err := json.NewDecoder(res.Body).Decode(&payload); err != nil {
		t.Fatal(err)
	}
	return payload.Published, payload.Subscriptions
}

func packetsWithin(track *webrtc.TrackRemote, window time.Duration) int {
	deadline := time.After(window)
	n := 0
	for {
		got := make(chan struct{}, 1)
		go func() {
			if _, _, err := track.ReadRTP(); err == nil {
				got <- struct{}{}
			}
		}()
		select {
		case <-got:
			n++
		case <-deadline:
			return n
		}
	}
}
