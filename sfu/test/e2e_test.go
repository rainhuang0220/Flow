// Package test contains end-to-end integration tests for the SFU: real
// WebSocket signaling plus real in-process pion WebRTC clients exchanging
// media through the server.
package test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/pion/rtp"
	"github.com/pion/webrtc/v4"
	"github.com/txhy/sfu/internal/admission"
	"github.com/txhy/sfu/internal/config"
	"github.com/txhy/sfu/internal/peer"
	"github.com/txhy/sfu/internal/sfu"
)

const testAdmissionSecret = "test-admission-secret-do-not-use-0123456789"

var ticketSeq atomic.Int64

func startSFU(t *testing.T, cfg *config.Config) (*sfu.Server, *httptest.Server, *admission.Memory) {
	t.Helper()
	if cfg == nil {
		cfg = config.DefaultConfig()
	}
	cfg.WebRTC.ICEServers = nil
	cfg.Admission.Secret = testAdmissionSecret
	cfg.Admission.InternalToken = "test-internal-token-do-not-use"
	mem := admission.NewMemory()
	server := sfu.NewServer(cfg)
	server.SetVerifier(mem)
	httpSrv := httptest.NewServer(server.Handler())
	t.Cleanup(func() {
		httpSrv.Close()
		server.Close()
	})
	return server, httpSrv, mem
}

// testClient is an in-process WebRTC client speaking signaling protocol v1.
type testClient struct {
	t    *testing.T
	name string
	ws   *websocket.Conn
	pc   *webrtc.PeerConnection

	id   string
	room string
	pid  int64

	writeMu sync.Mutex

	joined       chan []participantInfo
	peerJoined   chan string
	peerLeft     chan string
	trackCh      chan *webrtc.TrackRemote
	broadcastCh  chan peer.Message
	serverOffers chan struct{}
	serverErrors chan string
	layerChanged chan layerChangedMsg

	done chan struct{}
}

// layerChangedMsg carries a layer-changed receipt (signaling v1.1).
type layerChangedMsg struct {
	Publisher string
	Layer     string
}

type participantInfo struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

func newTestClient(t *testing.T, wsBase, room, name string) *testClient {
	t.Helper()

	seq := ticketSeq.Add(1)
	ticket, err := admission.Sign(testAdmissionSecret, admission.Claims{
		Exp:  time.Now().Add(2 * time.Minute).Unix(),
		JTI:  fmt.Sprintf("%032x", seq),
		Name: name,
		PID:  seq,
		Room: room,
		UID:  seq,
	})
	if err != nil {
		t.Fatalf("[%s] sign ticket: %v", name, err)
	}
	wsURL := fmt.Sprintf("%s/ws?ticket=%s", wsBase, url.QueryEscape(ticket))
	ws, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatalf("[%s] dial %s: %v", name, wsURL, err)
	}

	pc, err := webrtc.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		t.Fatalf("[%s] NewPeerConnection: %v", name, err)
	}

	c := &testClient{
		t:            t,
		name:         name,
		ws:           ws,
		pc:           pc,
		room:         room,
		pid:          seq,
		joined:       make(chan []participantInfo, 1),
		peerJoined:   make(chan string, 8),
		peerLeft:     make(chan string, 8),
		trackCh:      make(chan *webrtc.TrackRemote, 8),
		broadcastCh:  make(chan peer.Message, 8),
		serverOffers: make(chan struct{}, 4),
		serverErrors: make(chan string, 8),
		layerChanged: make(chan layerChangedMsg, 8),
		done:         make(chan struct{}),
	}

	pc.OnICECandidate(func(candidate *webrtc.ICECandidate) {
		if candidate == nil {
			return
		}
		init := candidate.ToJSON()
		c.send("ice-candidate", map[string]any{"candidate": init})
	})

	pc.OnTrack(func(track *webrtc.TrackRemote, _ *webrtc.RTPReceiver) {
		select {
		case c.trackCh <- track:
		default:
		}
	})

	go c.readLoop()
	return c
}

func (c *testClient) send(msgType string, data any) {
	raw, err := json.Marshal(data)
	if err != nil {
		c.t.Fatalf("[%s] marshal %s: %v", c.name, msgType, err)
	}
	msg, err := json.Marshal(peer.Message{Type: msgType, Data: raw})
	if err != nil {
		c.t.Fatalf("[%s] marshal envelope: %v", c.name, err)
	}
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	if err := c.ws.WriteMessage(websocket.TextMessage, msg); err != nil {
		c.t.Logf("[%s] send %s failed: %v", c.name, msgType, err)
	}
}

func (c *testClient) readLoop() {
	defer close(c.done)
	for {
		_, raw, err := c.ws.ReadMessage()
		if err != nil {
			return
		}
		var msg peer.Message
		if err := json.Unmarshal(raw, &msg); err != nil {
			c.t.Logf("[%s] bad message: %v", c.name, err)
			continue
		}

		switch msg.Type {
		case "joined":
			var data struct {
				PeerID       string            `json:"peer_id"`
				RoomID       string            `json:"room_id"`
				Participants []participantInfo `json:"participants"`
			}
			if err := json.Unmarshal(msg.Data, &data); err != nil {
				c.t.Errorf("[%s] bad joined data: %v", c.name, err)
				continue
			}
			c.id = data.PeerID
			c.joined <- data.Participants

		case "peer-joined":
			var data participantInfo
			if err := json.Unmarshal(msg.Data, &data); err == nil {
				c.peerJoined <- data.ID
			}

		case "peer-left":
			var data struct {
				ID string `json:"id"`
			}
			if err := json.Unmarshal(msg.Data, &data); err == nil {
				c.peerLeft <- data.ID
			}

		case "offer": // server-initiated renegotiation
			select {
			case c.serverOffers <- struct{}{}:
			default:
			}
			var data struct {
				SDP webrtc.SessionDescription `json:"sdp"`
			}
			if err := json.Unmarshal(msg.Data, &data); err != nil {
				c.t.Errorf("[%s] bad offer: %v", c.name, err)
				continue
			}
			if err := c.pc.SetRemoteDescription(data.SDP); err != nil {
				// A late renegotiation (e.g. another peer leaving and its
				// tracks being detached) may race with our own teardown;
				// that is expected, not a test failure.
				if c.pc.SignalingState() == webrtc.SignalingStateClosed {
					continue
				}
				c.t.Errorf("[%s] SetRemoteDescription(offer): %v", c.name, err)
				continue
			}
			answer, err := c.pc.CreateAnswer(nil)
			if err != nil {
				if c.pc.SignalingState() == webrtc.SignalingStateClosed {
					continue
				}
				c.t.Errorf("[%s] CreateAnswer: %v", c.name, err)
				continue
			}
			if err := c.pc.SetLocalDescription(answer); err != nil {
				// Same teardown race as SetRemoteDescription above: the
				// PeerConnection can close between CreateAnswer and this call.
				if c.pc.SignalingState() == webrtc.SignalingStateClosed || strings.Contains(err.Error(), "connection closed") {
					continue
				}
				c.t.Errorf("[%s] SetLocalDescription(answer): %v", c.name, err)
				continue
			}
			c.send("answer", map[string]any{"sdp": c.pc.LocalDescription()})

		case "answer":
			var data struct {
				SDP webrtc.SessionDescription `json:"sdp"`
			}
			if err := json.Unmarshal(msg.Data, &data); err != nil {
				c.t.Errorf("[%s] bad answer: %v", c.name, err)
				continue
			}
			if err := c.pc.SetRemoteDescription(data.SDP); err != nil {
				if c.pc.SignalingState() == webrtc.SignalingStateClosed {
					continue
				}
				c.t.Errorf("[%s] SetRemoteDescription(answer): %v", c.name, err)
			}

		case "ice-candidate":
			var data struct {
				Candidate *webrtc.ICECandidateInit `json:"candidate"`
			}
			if err := json.Unmarshal(msg.Data, &data); err == nil && data.Candidate != nil {
				if err := c.pc.AddICECandidate(*data.Candidate); err != nil {
					c.t.Logf("[%s] AddICECandidate: %v", c.name, err)
				}
			}

		case "broadcast":
			c.broadcastCh <- msg

		case "layer-changed":
			var data struct {
				Publisher string `json:"publisher"`
				Layer     string `json:"layer"`
			}
			if err := json.Unmarshal(msg.Data, &data); err == nil {
				c.layerChanged <- layerChangedMsg{Publisher: data.Publisher, Layer: data.Layer}
			}

		case "error":
			var data struct {
				Message string `json:"message"`
			}
			if err := json.Unmarshal(msg.Data, &data); err == nil {
				c.serverErrors <- data.Message
			}
		}
	}
}

// offer sends the client's initial offer and waits for nothing (the answer
// arrives asynchronously on the read loop).
func (c *testClient) offer() {
	c.t.Helper()
	offer, err := c.pc.CreateOffer(nil)
	if err != nil {
		c.t.Fatalf("[%s] CreateOffer: %v", c.name, err)
	}
	if err := c.pc.SetLocalDescription(offer); err != nil {
		c.t.Fatalf("[%s] SetLocalDescription(offer): %v", c.name, err)
	}
	c.send("offer", map[string]any{"sdp": c.pc.LocalDescription()})
}

func (c *testClient) close() {
	c.send("leave", map[string]any{})
	c.ws.Close()
	c.pc.Close()
}

func (c *testClient) awaitJoined(timeout time.Duration) []participantInfo {
	c.t.Helper()
	select {
	case parts := <-c.joined:
		return parts
	case <-time.After(timeout):
		c.t.Fatalf("[%s] timed out waiting for joined", c.name)
		return nil
	}
}

// startPublishing attaches a PCMU audio track and feeds it 20 ms packets.
func (c *testClient) startPublishing() webrtc.SSRC {
	c.t.Helper()

	track, err := webrtc.NewTrackLocalStaticRTP(
		webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypePCMU},
		"audio", c.name+"-audio",
	)
	if err != nil {
		c.t.Fatalf("[%s] NewTrackLocalStaticRTP: %v", c.name, err)
	}
	if _, err := c.pc.AddTrack(track); err != nil {
		c.t.Fatalf("[%s] AddTrack: %v", c.name, err)
	}

	ssrc := webrtc.SSRC(1000 + time.Now().UnixNano()%100000)
	go func() {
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
					PayloadType:    0, // PCMU static PT; rewritten per binding anyway
					SequenceNumber: seq,
					Timestamp:      ts,
					SSRC:           uint32(ssrc),
				},
				Payload: make([]byte, 160), // 20 ms of PCMU @ 8 kHz
			}
			seq++
			ts += 160
			if err := track.WriteRTP(pkt); err != nil {
				return
			}
		}
	}()
	return ssrc
}

func waitForConnection(t *testing.T, c *testClient, timeout time.Duration) {
	t.Helper()
	connected := make(chan struct{}, 1)
	c.pc.OnConnectionStateChange(func(state webrtc.PeerConnectionState) {
		if state == webrtc.PeerConnectionStateConnected {
			select {
			case connected <- struct{}{}:
			default:
			}
		}
	})
	// OnConnectionStateChange set after negotiation may have completed;
	// check current state first.
	if c.pc.ConnectionState() == webrtc.PeerConnectionStateConnected {
		return
	}
	select {
	case <-connected:
	case <-time.After(timeout):
		t.Fatalf("[%s] PeerConnection did not connect within %s", c.name, timeout)
	}
}

func TestE2EAudioForward(t *testing.T) {
	cfg := config.DefaultConfig()
	_, httpSrv, _ := startSFU(t, cfg)
	wsBase := "ws" + strings.TrimPrefix(httpSrv.URL, "http")
	const roomID = "e2e-room"

	// --- client A joins and publishes PCMU audio ---
	a := newTestClient(t, wsBase, roomID, "alice")
	defer a.close()

	partsA := a.awaitJoined(5 * time.Second)
	if len(partsA) != 1 || partsA[0].Name != "alice" {
		t.Fatalf("A joined participants = %+v, want only alice", partsA)
	}
	a.startPublishing()
	a.offer()
	waitForConnection(t, a, 10*time.Second)
	t.Logf("A connected as %s", a.id)

	// Give the server a beat to register A's published track (its OnTrack
	// fires on the first inbound RTP packet after DTLS completes).
	time.Sleep(500 * time.Millisecond)

	// --- client B joins recvonly and must receive A's audio ---
	b := newTestClient(t, wsBase, roomID, "bob")
	defer b.close()

	if _, err := b.pc.AddTransceiverFromKind(webrtc.RTPCodecTypeAudio,
		webrtc.RTPTransceiverInit{Direction: webrtc.RTPTransceiverDirectionRecvonly}); err != nil {
		t.Fatalf("[B] AddTransceiverFromKind: %v", err)
	}

	partsB := b.awaitJoined(5 * time.Second)
	if len(partsB) != 2 {
		t.Fatalf("B joined participants = %+v, want 2 participants", partsB)
	}
	foundA := false
	for _, p := range partsB {
		if p.ID == a.id && p.Name == "alice" {
			foundA = true
		}
	}
	if !foundA {
		t.Fatalf("B joined participants %+v missing A (%s)", partsB, a.id)
	}

	// A must be notified that B joined.
	select {
	case id := <-a.peerJoined:
		if id != b.id {
			t.Fatalf("A got peer-joined for %s, want %s", id, b.id)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("A did not receive peer-joined for B")
	}

	b.offer()

	// B must get A's track; streamID carries the publisher's peer ID.
	var track *webrtc.TrackRemote
	select {
	case track = <-b.trackCh:
	case <-time.After(15 * time.Second):
		t.Fatal("B did not receive a track within 15s")
	}
	if track.StreamID() != a.id {
		t.Fatalf("B track StreamID = %q, want A's peer ID %q", track.StreamID(), a.id)
	}
	t.Logf("B received track: stream=%s id=%s ssrc=%d kind=%s",
		track.StreamID(), track.ID(), track.SSRC(), track.Kind())

	// Read at least 10 of A's packets.
	deadline := time.After(15 * time.Second)
	type pktResult struct {
		ssrc uint32
		err  error
	}
	pktCh := make(chan pktResult, 64)
	go func() {
		for {
			pkt, _, err := track.ReadRTP()
			if err != nil {
				pktCh <- pktResult{err: err}
				return
			}
			pktCh <- pktResult{ssrc: pkt.SSRC}
		}
	}()

	received := 0
	for received < 10 {
		select {
		case res := <-pktCh:
			if res.err != nil {
				t.Fatalf("B ReadRTP failed after %d packets: %v", received, res.err)
			}
			if res.ssrc != uint32(track.SSRC()) {
				t.Fatalf("B packet SSRC = %d, want negotiated track SSRC %d", res.ssrc, track.SSRC())
			}
			received++
		case <-deadline:
			t.Fatalf("B received only %d/10 packets before deadline", received)
		}
	}
	t.Logf("B received %d RTP packets from A (ssrc=%d)", received, track.SSRC())

	// No protocol errors should have surfaced for either client.
	select {
	case msg := <-a.serverErrors:
		t.Fatalf("A received server error: %s", msg)
	case msg := <-b.serverErrors:
		t.Fatalf("B received server error: %s", msg)
	default:
	}
}

// TestLateJoinerNoGlare reproduces the glare first seen on the browser demo
// page: a peer that has joined over WebSocket but has not sent its initial
// offer yet must NOT receive a server-initiated offer when another peer's
// track registers mid-join. The fix gates Router.AddTrack on
// InitialNegotiated; the track still reaches the late joiner through
// SubscribePeer once its initial offer is answered.
func TestLateJoinerNoGlare(t *testing.T) {
	_, httpSrv, _ := startSFU(t, config.DefaultConfig())
	wsBase := "ws" + strings.TrimPrefix(httpSrv.URL, "http")
	const roomID = "glare-room"

	// B joins first but stays silent (no initial offer yet).
	b := newTestClient(t, wsBase, roomID, "bob")
	defer b.close()
	b.awaitJoined(5 * time.Second)

	// A joins and publishes; A's track registers while B is registered but
	// not yet negotiated — the exact glare window.
	a := newTestClient(t, wsBase, roomID, "alice")
	defer a.close()
	a.awaitJoined(5 * time.Second)
	a.startPublishing()
	a.offer()
	waitForConnection(t, a, 10*time.Second)

	// Buggy behavior would push a server offer to B within this window.
	select {
	case <-b.serverOffers:
		t.Fatal("B received a server offer before its initial offer (glare)")
	case <-time.After(2 * time.Second):
	}

	// B offers now; the deferred path (SubscribePeer after answer) must
	// still deliver A's track.
	if _, err := b.pc.AddTransceiverFromKind(webrtc.RTPCodecTypeAudio,
		webrtc.RTPTransceiverInit{Direction: webrtc.RTPTransceiverDirectionRecvonly}); err != nil {
		t.Fatalf("[B] AddTransceiverFromKind: %v", err)
	}
	b.offer()

	select {
	case track := <-b.trackCh:
		if track.StreamID() != a.id {
			t.Fatalf("B track StreamID = %q, want %q", track.StreamID(), a.id)
		}
	case <-time.After(15 * time.Second):
		t.Fatal("B did not receive A's track after its initial offer")
	}
}

func TestSignalingBasics(t *testing.T) {
	_, httpSrv, mem := startSFU(t, config.DefaultConfig())
	wsBase := "ws" + strings.TrimPrefix(httpSrv.URL, "http")

	// Missing or room/name-only URLs are not an admission. Anonymous create is gone.
	for _, raw := range []string{wsBase + "/ws", wsBase + "/ws?room=x", wsBase + "/ws?name=y"} {
		_, resp, err := websocket.DefaultDialer.Dial(raw, nil)
		if err == nil {
			t.Fatalf("dial %s succeeded, want 401", raw)
		}
		if resp == nil || resp.StatusCode != http.StatusUnauthorized {
			t.Fatalf("dial %s status = %v, want 401", raw, resp)
		}
	}

	evil, err := admission.Sign(testAdmissionSecret, admission.Claims{
		Exp:  time.Now().Add(time.Minute).Unix(),
		JTI:  fmt.Sprintf("%032x", ticketSeq.Add(1)),
		Name: "eve",
		PID:  4,
		Room: "sig-room",
		UID:  4,
	})
	if err != nil {
		t.Fatal(err)
	}
	header := http.Header{}
	header.Set("Origin", "https://evil.example")
	_, resp, err := websocket.DefaultDialer.Dial(wsBase+"/ws?ticket="+url.QueryEscape(evil), header)
	if err == nil {
		t.Fatal("cross-origin dial succeeded")
	}
	if resp == nil || resp.StatusCode != http.StatusForbidden {
		t.Fatalf("cross-origin status = %v, want 403", resp)
	}
	_ = mem

	// Broadcast forwarding: A's broadcast reaches B with from=A, not C.
	a := newTestClient(t, wsBase, "sig-room", "alice")
	defer a.close()
	a.awaitJoined(5 * time.Second)

	b := newTestClient(t, wsBase, "sig-room", "bob")
	defer b.close()
	b.awaitJoined(5 * time.Second)

	// A sees B join.
	select {
	case id := <-a.peerJoined:
		if id != b.id {
			t.Fatalf("A peer-joined = %s, want %s", id, b.id)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("A missed peer-joined for B")
	}

	a.send("broadcast", map[string]string{"type": "chat", "text": "hello"})
	a.send("broadcast", map[string]string{"type": "meeting-ended"})

	select {
	case msg := <-b.broadcastCh:
		if msg.From != a.id {
			t.Fatalf("broadcast from = %q, want %q", msg.From, a.id)
		}
		var data map[string]string
		if err := json.Unmarshal(msg.Data, &data); err != nil || data["text"] != "hello" {
			t.Fatalf("broadcast data = %s, want text=hello", msg.Data)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("B did not receive A's broadcast")
	}

	// meeting-ended is a control-plane message. A member must not relay it.
	select {
	case msg := <-b.broadcastCh:
		t.Fatalf("forbidden broadcast relayed: %s", msg.Data)
	case <-time.After(300 * time.Millisecond):
	}

	// A must not receive its own broadcast.
	select {
	case msg := <-a.broadcastCh:
		t.Fatalf("A received its own broadcast: %+v", msg)
	case <-time.After(300 * time.Millisecond):
	}

	// B leaves: A gets peer-left.
	b.close()
	select {
	case id := <-a.peerLeft:
		if id != b.id {
			t.Fatalf("A peer-left = %s, want %s", id, b.id)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("A missed peer-left for B")
	}
}

func TestCloseRoomClosesMedia(t *testing.T) {
	_, httpSrv, _ := startSFU(t, config.DefaultConfig())
	wsBase := "ws" + strings.TrimPrefix(httpSrv.URL, "http")
	const roomID = "close-media"
	a := newTestClient(t, wsBase, roomID, "alice")
	defer a.close()
	a.awaitJoined(5 * time.Second)
	a.startPublishing()
	a.offer()
	waitForConnection(t, a, 10*time.Second)

	closed := make(chan webrtc.PeerConnectionState, 1)
	watch := func(state webrtc.PeerConnectionState) {
		switch state {
		case webrtc.PeerConnectionStateClosed, webrtc.PeerConnectionStateFailed, webrtc.PeerConnectionStateDisconnected:
			select {
			case closed <- state:
			default:
			}
		}
	}
	a.pc.OnConnectionStateChange(watch)
	watch(a.pc.ConnectionState())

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

	select {
	case state := <-closed:
		t.Logf("media connection after close: %s", state)
	case <-time.After(5 * time.Second):
		t.Fatalf("media connection stayed %s", a.pc.ConnectionState())
	}

	probe, err := http.NewRequest(http.MethodGet, httpSrv.URL+"/internal/rooms/"+roomID, nil)
	if err != nil {
		t.Fatal(err)
	}
	probe.Header.Set("X-Flow-Internal", "test-internal-token-do-not-use")
	got, err := http.DefaultClient.Do(probe)
	if err != nil {
		t.Fatal(err)
	}
	got.Body.Close()
	if got.StatusCode != http.StatusNotFound {
		t.Fatalf("room probe = %d, want 404", got.StatusCode)
	}
}

func TestEndedRoomRejectsFreshTicket(t *testing.T) {
	_, httpSrv, mem := startSFU(t, config.DefaultConfig())
	mem.End("ended-room")
	ticket, err := admission.Sign(testAdmissionSecret, admission.Claims{
		Exp:  time.Now().Add(time.Minute).Unix(),
		JTI:  fmt.Sprintf("%032x", ticketSeq.Add(1)),
		Name: "ada",
		PID:  9,
		Room: "ended-room",
		UID:  9,
	})
	if err != nil {
		t.Fatal(err)
	}
	wsBase := "ws" + strings.TrimPrefix(httpSrv.URL, "http")
	_, resp, err := websocket.DefaultDialer.Dial(wsBase+"/ws?ticket="+url.QueryEscape(ticket), nil)
	if err == nil {
		t.Fatal("ended room accepted a fresh signature")
	}
	if resp == nil || resp.StatusCode != http.StatusForbidden {
		t.Fatalf("status = %v, want 403", resp)
	}
}

func TestRoomAPIRequiresInternalToken(t *testing.T) {
	_, httpSrv, _ := startSFU(t, config.DefaultConfig())
	res, err := http.Get(httpSrv.URL + "/api/rooms")
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("GET /api/rooms = %d, want 401", res.StatusCode)
	}
	req, err := http.NewRequest(http.MethodPost, httpSrv.URL+"/api/room/create", strings.NewReader(`{"name":"nope"}`))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	created, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	created.Body.Close()
	if created.StatusCode != http.StatusUnauthorized {
		t.Fatalf("POST /api/room/create = %d, want 401", created.StatusCode)
	}
	health, err := http.Get(httpSrv.URL + "/health")
	if err != nil {
		t.Fatal(err)
	}
	health.Body.Close()
	if health.StatusCode != http.StatusOK {
		t.Fatalf("GET /health = %d, want 200", health.StatusCode)
	}
	authed, err := http.NewRequest(http.MethodGet, httpSrv.URL+"/api/rooms", nil)
	if err != nil {
		t.Fatal(err)
	}
	authed.Header.Set("X-Flow-Internal", "test-internal-token-do-not-use")
	okRes, err := http.DefaultClient.Do(authed)
	if err != nil {
		t.Fatal(err)
	}
	okRes.Body.Close()
	if okRes.StatusCode != http.StatusOK {
		t.Fatalf("GET /api/rooms with token = %d, want 200", okRes.StatusCode)
	}
}
