// Simulcast end-to-end test: a publisher sends three video layers (RID
// q/h/f) and a subscriber is forwarded exactly one layer at a time, chosen
// server-side. Covers the default (highest layer), the set-layer signaling
// (v1.1) with its layer-changed receipt, and error replies.
package test

import (
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/pion/rtp"
	"github.com/pion/sdp/v3"
	"github.com/pion/webrtc/v4"
	"github.com/txhy/sfu/internal/config"
)

// layerMarker is the payload marker byte written into every RTP packet of
// the corresponding simulcast layer. pion rewrites SSRC/PT on the send
// path, so assertions key off this payload marker, never the SSRC.
var layerMarker = map[string]byte{"q": 0x01, "h": 0x02, "f": 0x03}

// startSimulcastPublishing publishes one video source as three simulcast
// layers (rid q/h/f) and feeds each layer 160-byte packets every 20 ms for
// the lifetime of the client.
//
// pion v4.2.18 send-side mechanics (verified against the module source and
// a live probe):
//   - AddTransceiverFromTrack with multiple SendEncodings produces NO
//     a=rid/a=simulcast SDP; the working API is AddTrack(base track with
//     RID) + RTPSender.AddEncoding(per-layer tracks), all layers sharing
//     track ID and stream ID.
//   - pion never writes the mid/rid header extensions into outgoing
//     packets, and the receive side identifies layers exclusively through
//     them (declared a=ssrc lines are dropped for simulcast m-sections).
//     The pumps below therefore inject both extensions manually, using the
//     extmap IDs from the negotiated answer — the same wire format a
//     browser produces.
func (c *testClient) startSimulcastPublishing() {
	c.t.Helper()

	codec := webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeVP8}
	rids := []string{"q", "h", "f"}
	tracks := make([]*webrtc.TrackLocalStaticRTP, len(rids))
	for i, rid := range rids {
		track, err := webrtc.NewTrackLocalStaticRTP(
			codec, "video", c.name+"-video", webrtc.WithRTPStreamID(rid))
		if err != nil {
			c.t.Fatalf("[%s] NewTrackLocalStaticRTP(%s): %v", c.name, rid, err)
		}
		tracks[i] = track
	}

	sender, err := c.pc.AddTrack(tracks[0])
	if err != nil {
		c.t.Fatalf("[%s] AddTrack: %v", c.name, err)
	}
	for _, track := range tracks[1:] {
		if err := sender.AddEncoding(track); err != nil {
			c.t.Fatalf("[%s] AddEncoding: %v", c.name, err)
		}
	}

	for i, rid := range rids {
		go c.simulcastLayerPump(tracks[i], rid, layerMarker[rid])
	}
}

// simulcastLayerPump writes one marked RTP packet every 20 ms on a single
// layer track until the client disconnects.
func (c *testClient) simulcastLayerPump(track *webrtc.TrackLocalStaticRTP, rid string, marker byte) {
	// The mid value comes from our own offer; the extmap IDs used on the
	// wire are the ones negotiated in the SFU's answer. Both must be known
	// before the first packet: the server probes only the first few
	// packets of an unknown SSRC for these extensions.
	mid, midID, ridID := "", 0, 0
	deadline := time.Now().Add(10 * time.Second)
	for mid == "" || midID == 0 || ridID == 0 {
		select {
		case <-c.done:
			return
		default:
		}
		if local := c.pc.LocalDescription(); local != nil && mid == "" {
			mid = midFromSDP(local.SDP)
		}
		if remote := c.pc.RemoteDescription(); remote != nil {
			midID = extmapIDFromSDP(remote.SDP, sdp.SDESMidURI)
			ridID = extmapIDFromSDP(remote.SDP, sdp.SDESRTPStreamIDURI)
		}
		if mid == "" || midID == 0 || ridID == 0 {
			if time.Now().After(deadline) {
				c.t.Errorf("[%s] timed out waiting for negotiated mid/extmap (mid=%q midID=%d ridID=%d)",
					c.name, mid, midID, ridID)
				return
			}
			time.Sleep(10 * time.Millisecond)
		}
	}
	c.t.Logf("[%s] pump layer %s starting: mid=%q midID=%d ridID=%d", c.name, rid, mid, midID, ridID)

	payload := make([]byte, 160)
	for i := range payload {
		payload[i] = marker
	}

	ticker := time.NewTicker(20 * time.Millisecond)
	defer ticker.Stop()
	var seq uint16
	var ts uint32
	for {
		select {
		case <-c.done:
			return
		case <-ticker.C:
		}
		pkt := &rtp.Packet{
			Header: rtp.Header{
				Version:        2,
				PayloadType:    96, // rewritten per negotiated binding anyway
				SequenceNumber: seq,
				Timestamp:      ts,
				SSRC:           1000, // rewritten per encoding anyway
			},
			Payload: payload,
		}
		if err := pkt.Header.SetExtension(uint8(midID), []byte(mid)); err != nil {
			c.t.Errorf("[%s] SetExtension(mid): %v", c.name, err)
			return
		}
		if err := pkt.Header.SetExtension(uint8(ridID), []byte(rid)); err != nil {
			c.t.Errorf("[%s] SetExtension(rid): %v", c.name, err)
			return
		}
		seq++
		ts += 3000 // 20 ms @ 90 kHz video clock
		if err := track.WriteRTP(pkt); err != nil {
			return
		}
	}
}

// midFromSDP returns the a=mid value of the first video m-line.
func midFromSDP(sdp string) string {
	inVideo := false
	for _, line := range strings.Split(sdp, "\r\n") {
		if strings.HasPrefix(line, "m=") {
			inVideo = strings.HasPrefix(line, "m=video")
			continue
		}
		if inVideo && strings.HasPrefix(line, "a=mid:") {
			return strings.TrimPrefix(line, "a=mid:")
		}
	}
	return ""
}

func TestExtmapIDMatchesRIDNotRepairStream(t *testing.T) {
	// Answer order from the failing TestSimulcastLayerForward run.
	// pion emits a=extmap from a map, so repaired-rtp-stream-id can precede
	// rtp-stream-id. The pump must still bind the RID id (2), not the repair id (3).
	answer := strings.Join([]string{
		"v=0",
		"m=video 9 UDP/TLS/RTP/SAVPF 96",
		"a=extmap:3 urn:ietf:params:rtp-hdrext:sdes:repaired-rtp-stream-id",
		"a=extmap:4 http://www.ietf.org/id/draft-holmer-rmcat-transport-wide-cc-extensions-01",
		"a=extmap:1 urn:ietf:params:rtp-hdrext:sdes:mid",
		"a=extmap:2/recvonly urn:ietf:params:rtp-hdrext:sdes:rtp-stream-id",
		"",
	}, "\r\n")

	if got := extmapIDFromSDP(answer, sdp.SDESRTPStreamIDURI); got != 2 {
		t.Fatalf("rtp-stream-id id = %d, want 2 (repair id 3 must not win)", got)
	}
	if got := extmapIDFromSDP(answer, sdp.SDESRepairRTPStreamIDURI); got != 3 {
		t.Fatalf("repaired-rtp-stream-id id = %d, want 3", got)
	}
	if got := extmapIDFromSDP(answer, sdp.SDESMidURI); got != 1 {
		t.Fatalf("mid id = %d, want 1", got)
	}
	if got := extmapIDFromSDP(answer, "rtp-stream-id"); got != 0 {
		t.Fatalf("substring rtp-stream-id id = %d, want 0", got)
	}
}

// extmapIDFromSDP returns the extmap ID of uri on the first video m-line.
// The URI must match the whole token. "rtp-stream-id" is a suffix of
// "repaired-rtp-stream-id", and pion writes a=extmap lines in map order, so
// a substring match sometimes selects the repair id. The SFU then classifies
// the layer as RTX and OnTrack never fires. The optional "/direction" suffix
// on the ID is ignored.
func extmapIDFromSDP(sdpText, uri string) int {
	inVideo := false
	for _, line := range strings.Split(sdpText, "\r\n") {
		if strings.HasPrefix(line, "m=") {
			inVideo = strings.HasPrefix(line, "m=video")
			continue
		}
		if !inVideo || !strings.HasPrefix(line, "a=extmap:") {
			continue
		}
		fields := strings.Fields(strings.TrimPrefix(line, "a=extmap:"))
		if len(fields) < 2 || fields[1] != uri {
			continue
		}
		tok := strings.SplitN(fields[0], "/", 2)[0]
		if id, err := strconv.Atoi(tok); err == nil {
			return id
		}
	}
	return 0
}

// readMarkers pumps the first payload byte of every received packet into ch.
func readMarkers(track *webrtc.TrackRemote, ch chan<- byte) {
	for {
		pkt, _, err := track.ReadRTP()
		if err != nil {
			return
		}
		if len(pkt.Payload) > 0 {
			select {
			case ch <- pkt.Payload[0]:
			default:
			}
		}
	}
}

// awaitMarker blocks until the first packet carrying marker `want` arrives;
// other markers within the window are tolerated (switch transients).
func awaitMarker(t *testing.T, ch <-chan byte, want byte, timeout time.Duration, what string) {
	t.Helper()
	deadline := time.After(timeout)
	for {
		select {
		case got := <-ch:
			if got == want {
				return
			}
		case <-deadline:
			t.Fatalf("timed out after %s waiting for %s (marker 0x%02x)", timeout, what, want)
		}
	}
}

func awaitLayerChanged(t *testing.T, c *testClient, publisher, layer string, timeout time.Duration) {
	t.Helper()
	deadline := time.After(timeout)
	for {
		select {
		case lc := <-c.layerChanged:
			if lc.Publisher == publisher && lc.Layer == layer {
				return
			}
			t.Fatalf("layer-changed = %+v, want publisher=%s layer=%s", lc, publisher, layer)
		case <-deadline:
			t.Fatalf("[%s] timed out waiting for layer-changed(%s, %s)", c.name, publisher, layer)
		}
	}
}

func awaitServerError(t *testing.T, c *testClient, substr string, timeout time.Duration) {
	t.Helper()
	deadline := time.After(timeout)
	for {
		select {
		case msg := <-c.serverErrors:
			if strings.Contains(msg, substr) {
				return
			}
			t.Fatalf("[%s] server error %q does not contain %q", c.name, msg, substr)
		case <-deadline:
			t.Fatalf("[%s] timed out waiting for server error containing %q", c.name, substr)
		}
	}
}

func TestSimulcastLayerForward(t *testing.T) {
	cfg := config.DefaultConfig()
	cfg.WebRTC.ICEServers = nil // host candidates only: hermetic loopback test

	srv, httpSrv, _ := startSFU(t, cfg)
	wsBase := "ws" + strings.TrimPrefix(httpSrv.URL, "http")
	const roomID = "simulcast-room"

	// --- publisher joins and publishes three video layers (q/h/f) ---
	pub := newTestClient(t, wsBase, roomID, "pub")
	defer pub.close()
	pub.awaitJoined(5 * time.Second)
	pub.startSimulcastPublishing()
	pub.offer()
	waitForConnection(t, pub, 10*time.Second)
	t.Logf("publisher connected as %s", pub.id)

	// Wait until the SFU has registered all three layers: each layer fires
	// OnTrack separately once its first packet arrives after DTLS.
	rm, err := srv.GetRoomManager().GetRoom(roomID)
	if err != nil {
		t.Fatalf("GetRoom(%s): %v", roomID, err)
	}
	layerDeadline := time.Now().Add(10 * time.Second)
	for rm.Router.LayerCount(pub.id) != 3 {
		if time.Now().After(layerDeadline) {
			if sd := pub.pc.RemoteDescription(); sd != nil {
				t.Logf("publisher answer SDP:\n%s", sd.SDP)
			}
			if sd := pub.pc.LocalDescription(); sd != nil {
				t.Logf("publisher offer SDP:\n%s", sd.SDP)
			}
			t.Fatalf("SFU registered %d layers for %s, want 3", rm.Router.LayerCount(pub.id), pub.id)
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Logf("SFU registered all 3 layers")

	// --- subscriber joins recvonly; must default to the highest layer (f) ---
	sub := newTestClient(t, wsBase, roomID, "sub")
	defer sub.close()
	if _, err := sub.pc.AddTransceiverFromKind(webrtc.RTPCodecTypeVideo,
		webrtc.RTPTransceiverInit{Direction: webrtc.RTPTransceiverDirectionRecvonly}); err != nil {
		t.Fatalf("[sub] AddTransceiverFromKind: %v", err)
	}
	sub.awaitJoined(5 * time.Second)
	sub.offer()

	var track *webrtc.TrackRemote
	select {
	case track = <-sub.trackCh:
	case <-time.After(15 * time.Second):
		t.Fatal("subscriber did not receive a track within 15s")
	}
	if track.StreamID() != pub.id {
		t.Fatalf("track StreamID = %q, want publisher peer ID %q", track.StreamID(), pub.id)
	}
	t.Logf("subscriber received track: stream=%s id=%s ssrc=%d kind=%s rid=%q",
		track.StreamID(), track.ID(), track.SSRC(), track.Kind(), track.RID())

	markers := make(chan byte, 256)
	go readMarkers(track, markers)

	// Default: the highest-ranked layer f (marker 0x03).
	awaitMarker(t, markers, layerMarker["f"], 15*time.Second, "default highest layer f")
	t.Logf("default layer f confirmed (marker 0x03)")

	// --- set-layer q: receipt + payload switch to marker 0x01 ---
	sub.send("set-layer", map[string]string{"publisher": pub.id, "layer": "q"})
	awaitLayerChanged(t, sub, pub.id, "q", 5*time.Second)
	t.Logf("layer-changed receipt received")
	awaitMarker(t, markers, layerMarker["q"], 10*time.Second, "switched layer q")
	t.Logf("switched to layer q (marker 0x01)")

	// --- error paths: unknown layer, unknown publisher ---
	sub.send("set-layer", map[string]string{"publisher": pub.id, "layer": "x"})
	awaitServerError(t, sub, "unknown layer", 5*time.Second)

	sub.send("set-layer", map[string]string{"publisher": "peer-nobody", "layer": "q"})
	awaitServerError(t, sub, "unknown publisher", 5*time.Second)

	// No protocol errors beyond the two asserted above.
	select {
	case msg := <-pub.serverErrors:
		t.Fatalf("publisher received server error: %s", msg)
	case msg := <-sub.serverErrors:
		t.Fatalf("subscriber received unexpected server error: %s", msg)
	default:
	}
}
