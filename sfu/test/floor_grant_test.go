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

// The room starts open: both publishers are forwarded. Hosted then keeps only
// the granted speaker. An older snapshot, and a same-generation snapshot that
// names someone else, do not put the other speaker back. Open again forwards
// both. Until the hosted snapshot is posted, the open forward path is still
// the one in effect.
func TestOpenHostedOpenForwardsOnlyTheGrant(t *testing.T) {
	_, httpSrv, _ := startSFU(t, nil)
	wsBase := "ws" + strings.TrimPrefix(httpSrv.URL, "http")
	const roomID = "mode-room"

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

	alice.startPublishing()
	alice.offer()
	waitForConnection(t, alice, 10*time.Second)
	bob.startPublishing()
	bob.offer()
	waitForConnection(t, bob, 10*time.Second)

	tracks := awaitTracks(t, carol, 2, 8*time.Second)
	aliceTrack := trackByStream(t, tracks, alice.id)
	bobTrack := trackByStream(t, tracks, bob.id)
	if n := packetsWithin(aliceTrack, 400*time.Millisecond); n == 0 {
		t.Fatal("open room forwarded no audio from alice")
	}
	if n := packetsWithin(bobTrack, 400*time.Millisecond); n == 0 {
		t.Fatal("open room forwarded no audio from bob")
	}
	published, subscriptions := roomMedia(t, httpSrv.URL, roomID)
	if published != 2 || subscriptions != 4 {
		t.Fatalf("open media published=%d subscriptions=%d, want 2 and 4", published, subscriptions)
	}
	_, _, droppedOpen := roomCounts(t, httpSrv.URL, roomID)

	alicePID := alice.pid
	applied, stale := postSnapshot(t, httpSrv.URL, roomID, "hosted", &alicePID, 1, nil, 1)
	if !applied || stale {
		t.Fatalf("hosted snapshot applied=%v stale=%v", applied, stale)
	}
	_, subscriptions = roomMedia(t, httpSrv.URL, roomID)
	if subscriptions != 2 {
		t.Fatalf("subscriptions after hosted = %d, want alice only", subscriptions)
	}
	if n := packetsWithin(aliceTrack, 500*time.Millisecond); n < 5 {
		t.Fatalf("holder forwarded %d packets after the mode switch", n)
	}
	if n := packetsWithin(bobTrack, 400*time.Millisecond); n > 2 {
		t.Fatalf("unauthorized publisher still forwarded %d packets", n)
	}
	_, _, droppedHosted := roomCounts(t, httpSrv.URL, roomID)
	if droppedHosted <= droppedOpen {
		t.Fatalf("dropped %d -> %d, the unauthorized publisher was not discarded", droppedOpen, droppedHosted)
	}

	bobPID := bob.pid
	lie, lieStale := postSnapshot(t, httpSrv.URL, roomID, "hosted", &bobPID, 1, nil, 1)
	if lie || !lieStale {
		t.Fatalf("same-generation other holder applied=%v stale=%v", lie, lieStale)
	}
	oldOpen, oldStale := postSnapshot(t, httpSrv.URL, roomID, "open", &alicePID, 0, nil, 0)
	if oldOpen || !oldStale {
		t.Fatalf("older open snapshot applied=%v stale=%v", oldOpen, oldStale)
	}
	if n := packetsWithin(bobTrack, 300*time.Millisecond); n > 2 {
		t.Fatalf("stale snapshots restored bob (%d packets)", n)
	}
	_, subscriptions = roomMedia(t, httpSrv.URL, roomID)
	if subscriptions != 2 {
		t.Fatalf("subscriptions after stale snapshots = %d, want 2", subscriptions)
	}

	applied, stale = postSnapshot(t, httpSrv.URL, roomID, "open", &alicePID, 2, nil, 2)
	if !applied || stale {
		t.Fatalf("return to open applied=%v stale=%v", applied, stale)
	}
	_, subscriptions = roomMedia(t, httpSrv.URL, roomID)
	if subscriptions != 4 {
		t.Fatalf("subscriptions back on open = %d, want 4", subscriptions)
	}
	bobAgain := awaitStream(t, carol, bob.id, 8*time.Second)
	if n := packetsWithin(aliceTrack, 500*time.Millisecond); n < 5 {
		t.Fatalf("alice forwarded %d packets after returning to open", n)
	}
	if n := packetsWithin(bobAgain, 500*time.Millisecond); n < 5 {
		t.Fatalf("bob forwarded %d packets after returning to open", n)
	}
}

func awaitTracks(t *testing.T, c *testClient, n int, timeout time.Duration) []*webrtc.TrackRemote {
	t.Helper()
	got := make([]*webrtc.TrackRemote, 0, n)
	deadline := time.After(timeout)
	for len(got) < n {
		select {
		case track := <-c.trackCh:
			got = append(got, track)
		case <-deadline:
			t.Fatalf("%s received %d tracks, want %d", c.name, len(got), n)
		}
	}
	return got
}

func awaitStream(t *testing.T, c *testClient, streamID string, timeout time.Duration) *webrtc.TrackRemote {
	t.Helper()
	deadline := time.After(timeout)
	for {
		select {
		case track := <-c.trackCh:
			if track.StreamID() == streamID {
				return track
			}
		case <-deadline:
			t.Fatalf("%s did not receive stream %s again", c.name, streamID)
		}
	}
}

func trackByStream(t *testing.T, tracks []*webrtc.TrackRemote, streamID string) *webrtc.TrackRemote {
	t.Helper()
	for _, track := range tracks {
		if track.StreamID() == streamID {
			return track
		}
	}
	t.Fatalf("no track with stream %s", streamID)
	return nil
}

func postSnapshot(t *testing.T, base, room, mode string, audio *int64, audioGen int64, screen *int64, screenGen int64) (applied, stale bool) {
	t.Helper()
	body, err := json.Marshal(map[string]any{
		"mode":                mode,
		"floorParticipantId":  audio,
		"floorGen":            audioGen,
		"screenParticipantId": screen,
		"screenGen":           screenGen,
	})
	if err != nil {
		t.Fatal(err)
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

func roomCounts(t *testing.T, base, room string) (published, subscriptions int, dropped uint64) {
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
		Published     int    `json:"published"`
		Subscriptions int    `json:"subscriptions"`
		Dropped       uint64 `json:"dropped"`
	}
	if err := json.NewDecoder(res.Body).Decode(&payload); err != nil {
		t.Fatal(err)
	}
	return payload.Published, payload.Subscriptions, payload.Dropped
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
