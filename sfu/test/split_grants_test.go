package test

import (
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/pion/rtp"
	"github.com/pion/webrtc/v4"
)

// Both presenters publish audio and screen RTP for the whole test. Inspect
// packets at a third peer, including after transferring just the microphone.
// Synthetic VP8 payloads test forwarding only. Chrome tests cover decoding.
func TestScreenContinuesWhenSpeakerChanges(t *testing.T) {
	_, server, _ := startSFU(t, nil)
	ws := "ws" + strings.TrimPrefix(server.URL, "http")
	const room = "split-grants"
	a := newTestClient(t, ws, room, "speaker")
	defer a.close()
	b := newTestClient(t, ws, room, "presenter")
	defer b.close()
	c := newTestClient(t, ws, room, "audience")
	defer c.close()
	for _, client := range []*testClient{a, b, c} {
		client.awaitJoined(5 * time.Second)
	}
	for _, kind := range []webrtc.RTPCodecType{webrtc.RTPCodecTypeAudio, webrtc.RTPCodecTypeVideo} {
		if _, err := c.pc.AddTransceiverFromKind(kind, webrtc.RTPTransceiverInit{Direction: webrtc.RTPTransceiverDirectionRecvonly}); err != nil {
			t.Fatal(err)
		}
	}
	c.offer()
	waitForConnection(t, c, 10*time.Second)
	grant := func(speaker *testClient, generation int64) {
		t.Helper()
		if applied, stale := postGrant(t, server.URL, room, speaker.pid, generation, b.pid, 1); !applied || stale {
			t.Fatalf("grant %d: applied=%v stale=%v", generation, applied, stale)
		}
	}
	grant(a, 1)
	for _, client := range []*testClient{a, b} {
		client.startPublishing()
		screen, err := webrtc.NewTrackLocalStaticRTP(webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeVP8}, "screen", client.name+"-screen")
		if err != nil {
			t.Fatal(err)
		}
		if _, err = client.pc.AddTrack(screen); err != nil {
			t.Fatal(err)
		}
		go func(client *testClient, screen *webrtc.TrackLocalStaticRTP) {
			tick := time.NewTicker(40 * time.Millisecond)
			defer tick.Stop()
			for seq := uint16(1); ; seq++ {
				select {
				case <-client.done:
					return
				case <-tick.C:
				}
				if err := screen.WriteRTP(&rtp.Packet{Header: rtp.Header{
					Version: 2, Marker: true, SequenceNumber: seq, Timestamp: uint32(seq) * 3600,
				}, Payload: []byte{0x10, 0, 0, 0, 0x9d, 0x01, 0x2a, 0, 1, 0, 1}}); err != nil {
					return
				}
			}
		}(client, screen)
		client.offer()
		waitForConnection(t, client, 10*time.Second)
	}
	tracks := awaitTracks(t, c, 2, 8*time.Second)
	audio := trackByStream(t, tracks, a.id)
	video := trackByStream(t, tracks, b.id)
	if audio.Kind() != webrtc.RTPCodecTypeAudio || video.Kind() != webrtc.RTPCodecTypeVideo {
		t.Fatal("listener received the wrong media")
	}
	count := func(track *webrtc.TrackRemote) *atomic.Uint64 {
		var packets atomic.Uint64
		go func() {
			for {
				if _, _, err := track.ReadRTP(); err != nil {
					return
				}
				packets.Add(1)
			}
		}()
		return &packets
	}
	voiceA, screenB := count(audio), count(video)
	check := func(stage string, voice *atomic.Uint64) {
		t.Helper()
		v0, s0 := voice.Load(), screenB.Load()
		select {
		case unexpected := <-c.trackCh:
			t.Fatalf("%s: unexpected %s from %s", stage, unexpected.Kind(), unexpected.StreamID())
		case <-time.After(600 * time.Millisecond):
		}
		v, s := voice.Load()-v0, screenB.Load()-s0
		t.Logf("%s: listener received audio=%d, original screen=%d packets in 600ms", stage, v, s)
		if v < 5 || s < 5 {
			t.Fatalf("%s: missing media at listener", stage)
		}
		if pubs, subs := roomMedia(t, server.URL, room); pubs != 4 || subs != 4 {
			t.Fatalf("%s: publishers=%d subscriptions=%d, want 4 tracks with two listeners each", stage, pubs, subs)
		}
	}
	check("A speaks, B shares", voiceA)
	grant(b, 2)
	if applied, stale := postGrant(t, server.URL, room, a.pid, 1, b.pid, 1); applied || !stale {
		t.Fatal("old audio grant incorrectly restored")
	}
	next := awaitTracks(t, c, 1, 8*time.Second)[0]
	if next.Kind() != webrtc.RTPCodecTypeAudio || next.StreamID() != b.id {
		t.Fatal("expected only B's new audio track")
	}
	voiceB := count(next)
	// Let packets already in flight drain before checking the revoked source.
	time.Sleep(150 * time.Millisecond)
	stopped := voiceA.Load()
	check("B speaks, B shares", voiceB)
	if voiceA.Load() != stopped {
		t.Fatal("previous speaker still audible after transfer")
	}
}
