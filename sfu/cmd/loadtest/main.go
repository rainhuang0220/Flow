// Package main implements an N-client audio load test for the Flow SFU.
//
// Every client runs the full signaling protocol v1 flow: join over WebSocket,
// publish a PCMU audio track (one 160-byte RTP packet every 20 ms), answer
// server-initiated renegotiation offers and trickle ICE. Each client receives
// every other client's track. Measurement starts only after a full
// subscription mesh is established (every client got at least one packet from
// every other client).
//
// A packet is identified by a measurement tag stamped into its synthetic
// payload, not by its 16-bit RTP sequence number, which repeats every 65536
// packets and cannot tell a long measurement apart from a duplicate. The
// delivery rate counts a packet only when it was sent inside the window, and
// only once. Packets still in flight from before the window, duplicates,
// packets that arrive behind the duplicate-detection span, and packets whose
// tag does not describe them are reported separately and are not the success
// rate. Metrics: per-client / per-publisher packet counts, delivery rate,
// receive-side jitter (RMS deviation from the 20 ms packet interval, sampled
// on a few clients) and, in in-process mode, goroutine counts as a coarse
// leak check.
//
// Usage:
//
//	go run ./cmd/loadtest -n 12 -dur 15                  # in-process SFU
//	go run ./cmd/loadtest -n 12 -dur 15 -port localhost:7100
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"math"
	"net/http/httptest"
	"net/url"
	"os"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gorilla/websocket"
	"github.com/pion/rtp"
	"github.com/pion/webrtc/v4"
	"github.com/txhy/sfu/internal/admission"
	"github.com/txhy/sfu/internal/config"
	"github.com/txhy/sfu/internal/peer"
	"github.com/txhy/sfu/internal/sfu"
	"github.com/txhy/sfu/pkg/logger"
)

const (
	packetInterval = 20 * time.Millisecond
	payloadBytes   = 160 // 20 ms of PCMU @ 8 kHz
	jitterSampleN  = 3   // clients sampled for jitter
)

// --- jitter sampler (per-track RMS deviation of inter-arrival vs 20 ms) ---

type trackJitter struct {
	last    time.Time
	samples int64
	sumSq   float64 // (interval - 20ms)^2 in ms^2
}

type jitterSampler struct {
	mu     sync.Mutex
	tracks map[string]*trackJitter // keyed by publisher stream id
}

func newJitterSampler() *jitterSampler {
	return &jitterSampler{tracks: make(map[string]*trackJitter)}
}

func (j *jitterSampler) add(pub string, at time.Time) {
	j.mu.Lock()
	defer j.mu.Unlock()
	tj, ok := j.tracks[pub]
	if !ok {
		tj = &trackJitter{}
		j.tracks[pub] = tj
	}
	if !tj.last.IsZero() {
		dev := float64(at.Sub(tj.last).Microseconds())/1000.0 - 20.0
		tj.sumSq += dev * dev
		tj.samples++
	}
	tj.last = at
}

func (j *jitterSampler) reset() {
	j.mu.Lock()
	j.tracks = make(map[string]*trackJitter)
	j.mu.Unlock()
}

// stats returns mean/max per-track RMS jitter (ms) and total sample count.
func (j *jitterSampler) stats() (meanRMS, maxRMS float64, samples, tracks int64) {
	j.mu.Lock()
	defer j.mu.Unlock()
	var sum float64
	for _, tj := range j.tracks {
		if tj.samples == 0 {
			continue
		}
		rms := math.Sqrt(tj.sumSq / float64(tj.samples))
		sum += rms
		tracks++
		samples += tj.samples
		if rms > maxRMS {
			maxRMS = rms
		}
	}
	if tracks > 0 {
		meanRMS = sum / float64(tracks)
	}
	return
}

// --- load-test client (signaling protocol v1, mirrors test/e2e_test.go) ---

type client struct {
	idx  int
	name string
	id   string // server-assigned peer id, also the stream id of its track

	ws    *websocket.Conn
	pc    *webrtc.PeerConnection
	track *webrtc.TrackLocalStaticRTP
	ssrc  uint32

	measuring *atomic.Bool // shared: counters only count inside the window

	writeMu   sync.Mutex
	done      chan struct{} // closed on client teardown
	stopPub   chan struct{} // closed at the end of the measurement window
	closeOnce sync.Once

	connected  atomic.Bool
	serverErrs atomic.Int64

	// measurement-window counters
	sent       atomic.Int64
	sendFailed atomic.Int64
	recvBytes  atomic.Int64

	window sendWindow

	peers map[string]*client // publisher stream id -> client, set before the window

	pubsMu sync.Mutex
	meters map[string]*pairMeter // publisher stream id -> per-pair counters

	firstPktMu sync.Mutex
	firstPkt   map[string]bool // publisher stream id -> >=1 packet ever received

	joined     chan struct{} // closed when the server welcome arrives
	joinedOnce sync.Once

	jitter *jitterSampler

	candMu        sync.Mutex
	remoteDescSet bool
	pendingCands  []webrtc.ICECandidateInit
}

// newClient dials, joins, starts publishing and sends the initial offer.
func newClient(wsBase, room, name, secret string, idx int, measuring *atomic.Bool) (*client, error) {
	ticket, err := admission.Sign(secret, admission.Claims{
		Exp:  time.Now().Add(10 * time.Minute).Unix(),
		JTI:  fmt.Sprintf("%032x", idx+1),
		Name: name,
		PID:  int64(idx + 1),
		Room: room,
		UID:  int64(idx + 1),
	})
	if err != nil {
		return nil, err
	}
	wsURL := fmt.Sprintf("%s/ws?ticket=%s", wsBase, url.QueryEscape(ticket))
	dialer := &websocket.Dialer{HandshakeTimeout: 10 * time.Second}
	ws, _, err := dialer.Dial(wsURL, nil)
	if err != nil {
		return nil, fmt.Errorf("dial: %w", err)
	}

	pc, err := webrtc.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		ws.Close()
		return nil, fmt.Errorf("NewPeerConnection: %w", err)
	}

	c := &client{
		idx:       idx,
		name:      name,
		ws:        ws,
		pc:        pc,
		ssrc:      uint32(100000 + idx),
		measuring: measuring,
		done:      make(chan struct{}),
		stopPub:   make(chan struct{}),
		meters:    make(map[string]*pairMeter),
		firstPkt:  make(map[string]bool),
		joined:    make(chan struct{}),
		jitter:    newJitterSampler(),
	}

	c.track, err = webrtc.NewTrackLocalStaticRTP(
		webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypePCMU},
		"audio", name+"-audio",
	)
	if err != nil {
		c.close()
		return nil, fmt.Errorf("NewTrackLocalStaticRTP: %w", err)
	}
	if _, err := c.pc.AddTrack(c.track); err != nil {
		c.close()
		return nil, fmt.Errorf("AddTrack: %w", err)
	}

	pc.OnICECandidate(func(candidate *webrtc.ICECandidate) {
		if candidate == nil {
			return
		}
		c.send("ice-candidate", map[string]any{"candidate": candidate.ToJSON()})
	})
	pc.OnTrack(func(track *webrtc.TrackRemote, _ *webrtc.RTPReceiver) {
		go c.readTrack(track)
	})
	pc.OnConnectionStateChange(func(state webrtc.PeerConnectionState) {
		if state == webrtc.PeerConnectionStateConnected {
			c.connected.Store(true)
		}
	})

	go c.readLoop()

	// Wait for the server welcome.
	select {
	case <-c.joined:
	case <-time.After(10 * time.Second):
		c.close()
		return nil, fmt.Errorf("timed out waiting for joined")
	}

	go c.publishLoop()

	offer, err := c.pc.CreateOffer(nil)
	if err != nil {
		c.close()
		return nil, fmt.Errorf("CreateOffer: %w", err)
	}
	if err := c.pc.SetLocalDescription(offer); err != nil {
		c.close()
		return nil, fmt.Errorf("SetLocalDescription(offer): %w", err)
	}
	c.send("offer", map[string]any{"sdp": c.pc.LocalDescription()})
	return c, nil
}

func (c *client) send(msgType string, data any) {
	raw, err := json.Marshal(data)
	if err != nil {
		return
	}
	msg, err := json.Marshal(peer.Message{Type: msgType, Data: raw})
	if err != nil {
		return
	}
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	_ = c.ws.WriteMessage(websocket.TextMessage, msg)
}

func (c *client) markRemoteDescSet() {
	c.candMu.Lock()
	pending := c.pendingCands
	c.pendingCands = nil
	c.remoteDescSet = true
	c.candMu.Unlock()
	for _, cand := range pending {
		_ = c.pc.AddICECandidate(cand)
	}
}

func (c *client) addICECandidate(cand webrtc.ICECandidateInit) {
	c.candMu.Lock()
	if !c.remoteDescSet {
		c.pendingCands = append(c.pendingCands, cand)
		c.candMu.Unlock()
		return
	}
	c.candMu.Unlock()
	_ = c.pc.AddICECandidate(cand)
}

func (c *client) readLoop() {
	for {
		_, raw, err := c.ws.ReadMessage()
		if err != nil {
			return
		}
		var msg peer.Message
		if err := json.Unmarshal(raw, &msg); err != nil {
			continue
		}

		switch msg.Type {
		case "joined":
			var data struct {
				PeerID string `json:"peer_id"`
			}
			if err := json.Unmarshal(msg.Data, &data); err == nil {
				c.id = data.PeerID
				c.joinedOnce.Do(func() { close(c.joined) })
			}

		case "offer": // server-initiated renegotiation
			var data struct {
				SDP webrtc.SessionDescription `json:"sdp"`
			}
			if err := json.Unmarshal(msg.Data, &data); err != nil {
				continue
			}
			if err := c.pc.SetRemoteDescription(data.SDP); err != nil {
				if c.pc.SignalingState() != webrtc.SignalingStateClosed {
					fmt.Fprintf(os.Stderr, "[%s] SetRemoteDescription(offer): %v\n", c.name, err)
				}
				continue
			}
			c.markRemoteDescSet()
			answer, err := c.pc.CreateAnswer(nil)
			if err != nil {
				continue
			}
			if err := c.pc.SetLocalDescription(answer); err != nil {
				continue
			}
			c.send("answer", map[string]any{"sdp": c.pc.LocalDescription()})

		case "answer":
			var data struct {
				SDP webrtc.SessionDescription `json:"sdp"`
			}
			if err := json.Unmarshal(msg.Data, &data); err != nil {
				continue
			}
			if err := c.pc.SetRemoteDescription(data.SDP); err != nil {
				if c.pc.SignalingState() != webrtc.SignalingStateClosed {
					fmt.Fprintf(os.Stderr, "[%s] SetRemoteDescription(answer): %v\n", c.name, err)
				}
				continue
			}
			c.markRemoteDescSet()

		case "ice-candidate":
			var data struct {
				Candidate *webrtc.ICECandidateInit `json:"candidate"`
			}
			if err := json.Unmarshal(msg.Data, &data); err == nil && data.Candidate != nil {
				c.addICECandidate(*data.Candidate)
			}

		case "error":
			c.serverErrs.Add(1)
		}
	}
}

// publishLoop writes one silent PCMU packet every 20 ms (as in e2e).
func (c *client) publishLoop() {
	ticker := time.NewTicker(packetInterval)
	defer ticker.Stop()
	var ext uint64
	var ts uint32
	for {
		select {
		case <-c.done:
			return
		case <-c.stopPub:
			return
		case <-ticker.C:
		}
		payload := make([]byte, payloadBytes)
		encodeTag(payload, uint32(c.idx), ext)
		pkt := &rtp.Packet{
			Header: rtp.Header{
				Version:        2,
				PayloadType:    0, // PCMU static PT; rewritten per binding anyway
				SequenceNumber: uint16(ext),
				Timestamp:      ts,
				SSRC:           c.ssrc,
			},
			Payload: payload,
		}
		this := ext
		ext++
		ts += payloadBytes
		// Publish the index bound before WriteRTP. In-process forwarding can
		// deliver the packet before WriteRTP returns; the receiver would
		// otherwise see an index that is not in the window yet and drop it.
		if c.armWindow(this) {
			if err := c.track.WriteRTP(pkt); err == nil {
				c.sent.Add(1)
			} else {
				// The index is already inside the window and is not in the
				// denominator; the run can no longer be read as a rate.
				c.sendFailed.Add(1)
			}
			continue
		}
		_ = c.track.WriteRTP(pkt)
	}
}

// armWindow includes ext in the measurement window when the window is open.
// The index is visible to receivers before the packet is written.
func (c *client) armWindow(ext uint64) bool {
	if !c.measuring.Load() {
		return false
	}
	c.window.arm(ext)
	return true
}

// totals sums this subscriber's per-publisher meters.
func (c *client) totals() (inWindow, preWindow, dupes, tooLate, corrupt, misattributed int64) {
	c.pubsMu.Lock()
	defer c.pubsMu.Unlock()
	for _, m := range c.meters {
		inWindow += m.inWindow
		preWindow += m.preWindow
		dupes += m.dupes
		tooLate += m.tooLate
		corrupt += m.corrupt
		misattributed += m.misattributed
	}
	return
}

// deliveredFrom is the number of distinct in-window packets this subscriber
// received from pub.
func (c *client) deliveredFrom(pub string) int64 {
	c.pubsMu.Lock()
	defer c.pubsMu.Unlock()
	if m := c.meters[pub]; m != nil {
		return m.inWindow
	}
	return 0
}

// readTrack counts packets/bytes per publisher and feeds the jitter sampler.
func (c *client) readTrack(track *webrtc.TrackRemote) {
	pub := track.StreamID() // the SFU sets stream id = publisher peer id
	for {
		pkt, _, err := track.ReadRTP()
		if err != nil {
			return
		}
		c.firstPktMu.Lock()
		c.firstPkt[pub] = true
		c.firstPktMu.Unlock()

		if !c.measuring.Load() {
			continue
		}
		// Looked up per packet: resetWindow replaces the map, so a meter
		// captured once would be orphaned and its counts lost.
		c.pubsMu.Lock()
		m := c.meters[pub]
		if m == nil {
			m = newPairMeter(dedupeSpan)
			c.meters[pub] = m
		}
		pubClient := c.peers[pub]
		if pubClient == nil {
			m.preWindow++
			c.pubsMu.Unlock()
			continue
		}
		class := m.observe(&pubClient.window, uint32(pubClient.idx), pkt.SequenceNumber, pkt.Payload)
		c.pubsMu.Unlock()
		if class != classInWindow {
			continue
		}
		c.recvBytes.Add(int64(len(pkt.Payload)))
		c.jitter.add(pub, time.Now())
	}
}

func (c *client) resetWindow() {
	c.sent.Store(0)
	c.sendFailed.Store(0)
	c.recvBytes.Store(0)
	c.window.reset()
	c.pubsMu.Lock()
	c.meters = make(map[string]*pairMeter)
	c.pubsMu.Unlock()
	c.jitter.reset()
}

func (c *client) close() {
	c.closeOnce.Do(func() {
		close(c.done)
		c.send("leave", map[string]any{})
		c.ws.Close()
		c.pc.Close()
	})
}

// establishedPairs counts (subscriber, publisher) pairs with >=1 packet.
func establishedPairs(active []*client) (established, total int) {
	for _, c := range active {
		c.firstPktMu.Lock()
		for _, o := range active {
			if o == c {
				continue
			}
			total++
			if c.firstPkt[o.id] {
				established++
			}
		}
		c.firstPktMu.Unlock()
	}
	return
}

func main() {
	n := flag.Int("n", 12, "number of clients")
	dur := flag.Float64("dur", 15, "measurement duration in seconds")
	port := flag.String("port", "", "external SFU host:port (e.g. localhost:7100); empty = run an in-process SFU")
	room := flag.String("room", "loadtest", "room id")
	span := flag.Uint64("dedupe", 16384, "packets of duplicate-detection history per subscriber/publisher pair")
	flag.Parse()

	if !validDedupeSpan(*span) {
		fmt.Fprintf(os.Stderr, "-dedupe must be between %d and %d packets\n", minDedupeSpan, maxDedupeSpan)
		os.Exit(2)
	}
	dedupeSpan = *span

	switch strings.ToLower(os.Getenv("SFU_LOG_LEVEL")) {
	case "debug":
		logger.SetLevel(logger.DEBUG)
	case "info":
		logger.SetLevel(logger.INFO)
	default:
		// Keep the report readable; server per-peer INFO logs are noise here.
		logger.SetLevel(logger.WARN)
	}

	inProcess := *port == ""
	var wsBase string
	var server *sfu.Server
	var httpSrv *httptest.Server

	gorBaseline := runtime.NumGoroutine()
	secret := os.Getenv("SFU_ADMISSION_SECRET")
	if inProcess {
		cfg := config.DefaultConfig()
		cfg.WebRTC.ICEServers = nil // host candidates only: hermetic loopback
		cfg.Redis.Host = ""         // no Redis dependency for the load test
		secret = "loadtest-admission-secret-not-for-production"
		cfg.Admission.Secret = secret
		cfg.Admission.UseMemory = true
		cfg.Admission.InternalToken = "loadtest-internal-token"
		server = sfu.NewServer(cfg)
		httpSrv = httptest.NewServer(server.Handler())
		wsBase = "ws" + strings.TrimPrefix(httpSrv.URL, "http")
	} else {
		if secret == "" {
			fmt.Fprintln(os.Stderr, "external load test requires SFU_ADMISSION_SECRET")
			os.Exit(2)
		}
		if strings.HasPrefix(*port, "ws://") || strings.HasPrefix(*port, "wss://") {
			wsBase = *port
		} else {
			wsBase = "ws://" + *port
		}
	}

	mode := "external " + wsBase
	if inProcess {
		mode = "in-process SFU " + wsBase
	}
	fmt.Printf("=== SFU load test ===\nmode=%s room=%s n=%d dur=%.1fs\n", mode, *room, *n, *dur)

	measuring := &atomic.Bool{}

	// --- setup phase: join all clients ---
	setupStart := time.Now()
	var clients []*client
	failed := 0
	for i := 0; i < *n; i++ {
		name := fmt.Sprintf("lt-%03d", i)
		c, err := newClient(wsBase, *room, name, secret, i, measuring)
		if err != nil {
			fmt.Printf("[setup] %s failed: %v\n", name, err)
			failed++
			continue
		}
		clients = append(clients, c)
		time.Sleep(25 * time.Millisecond) // pace the join storm a little
	}
	fmt.Printf("[setup] %d/%d clients joined in %s (failed: %d)\n",
		len(clients), *n, time.Since(setupStart).Round(time.Millisecond), failed)

	// --- connect phase: wait for every PeerConnection ---
	connectDeadline := time.Now().Add(20 * time.Second)
	var active []*client
	for _, c := range clients {
		for time.Now().Before(connectDeadline) && !c.connected.Load() {
			time.Sleep(50 * time.Millisecond)
		}
		if c.connected.Load() {
			active = append(active, c)
		} else {
			fmt.Printf("[connect] %s did not reach connected state\n", c.name)
			failed++
			c.close()
		}
	}
	fmt.Printf("[connect] %d/%d PeerConnections connected\n", len(active), len(clients))
	if len(active) < 2 {
		fmt.Println("fewer than 2 active clients, aborting")
		for _, c := range active {
			c.close()
		}
		os.Exit(1)
	}

	// --- mesh phase: wait until every client receives from every other ---
	meshTimeout := 60 * time.Second
	meshDeadline := time.Now().Add(meshTimeout)
	lastLog := time.Now()
	var established, totalPairs int
	for {
		established, totalPairs = establishedPairs(active)
		if established == totalPairs {
			break
		}
		if time.Now().After(meshDeadline) {
			fmt.Printf("[mesh] TIMEOUT after %s: %d/%d pairs established\n", meshTimeout, established, totalPairs)
			for _, c := range active {
				c.firstPktMu.Lock()
				for _, o := range active {
					if o != c && !c.firstPkt[o.id] {
						fmt.Printf("[mesh]   missing: %s <- %s\n", c.name, o.name)
					}
				}
				c.firstPktMu.Unlock()
			}
			break
		}
		if time.Since(lastLog) > 5*time.Second {
			fmt.Printf("[mesh] %d/%d pairs established...\n", established, totalPairs)
			lastLog = time.Now()
		}
		time.Sleep(100 * time.Millisecond)
	}
	meshComplete := established == totalPairs
	fmt.Printf("[mesh] %d/%d subscriber-publisher pairs established (complete: %v)\n",
		established, totalPairs, meshComplete)

	gorSteady := runtime.NumGoroutine()

	// --- measurement window ---
	peers := make(map[string]*client, len(active))
	for _, c := range active {
		peers[c.id] = c
	}
	for _, c := range active {
		c.resetWindow()
		c.peers = peers
	}
	measuring.Store(true)
	fmt.Printf("[measure] window open, running %.1fs...\n", *dur)
	time.Sleep(time.Duration(*dur * float64(time.Second)))
	for _, c := range active {
		close(c.stopPub) // stop publishing; keep receiving
	}
	time.Sleep(500 * time.Millisecond) // drain in-flight packets
	measuring.Store(false)

	// --- report ---
	var totalSent, totalRecv, totalBytes, totalExpected, totalSendFailed int64
	type row struct {
		c        *client
		expected int64
	}
	rows := make([]row, 0, len(active))
	for _, c := range active {
		var exp int64
		c.firstPktMu.Lock()
		for _, o := range active {
			if o != c && c.firstPkt[o.id] {
				exp += o.sent.Load()
			}
		}
		c.firstPktMu.Unlock()
		rows = append(rows, row{c, exp})
		totalSent += c.sent.Load()
		totalSendFailed += c.sendFailed.Load()
		totalBytes += c.recvBytes.Load()
		totalExpected += exp
		inWindow, _, _, _, _, _ := c.totals()
		totalRecv += inWindow
	}

	fmt.Println("\n--- per-client ------------------------------------------------")
	fmt.Printf("%-8s %8s %8s %9s %10s %12s\n", "client", "sent", "recv", "expected", "delivery%", "recv_bytes")
	for _, r := range rows {
		inWindow, _, _, _, _, _ := r.c.totals()
		fmt.Printf("%-8s %8d %8d %9d %10s %12d\n",
			r.c.name, r.c.sent.Load(), inWindow, r.expected,
			formatDelivery(inWindow, r.expected), r.c.recvBytes.Load())
	}

	fmt.Println("\n--- per-publisher ---------------------------------------------")
	fmt.Printf("%-22s %8s %10s %9s %10s\n", "publisher", "sent", "delivered", "expected", "delivery%")
	for _, p := range active {
		var delivered, expected int64
		for _, c := range active {
			if c == p {
				continue
			}
			delivered += c.deliveredFrom(p.id)
			c.firstPktMu.Lock()
			if c.firstPkt[p.id] {
				expected += p.sent.Load()
			}
			c.firstPktMu.Unlock()
		}
		fmt.Printf("%-22s %8d %10d %9d %10s\n", p.name+"("+p.id+")", p.sent.Load(), delivered, expected, formatDelivery(delivered, expected))
	}

	// Jitter over the first few active clients.
	var jMean, jMax float64
	var jSamples, jTracks int64
	for i, c := range active {
		if i >= jitterSampleN {
			break
		}
		m, mx, s, t := c.jitter.stats()
		jMean = (jMean*float64(jTracks) + m*float64(t)) / float64(jTracks+t)
		if mx > jMax {
			jMax = mx
		}
		jSamples += s
		jTracks += t
	}

	delivery, deliveryBounded := deliveryRate(totalRecv, totalExpected)
	var preWindow, dupes, tooLate, corrupt, misattributed int64
	for _, c := range active {
		_, pre, dup, late, bad, wrong := c.totals()
		preWindow += pre
		dupes += dup
		tooLate += late
		corrupt += bad
		misattributed += wrong
	}

	var serverErrTotal int64
	for _, c := range active {
		serverErrTotal += c.serverErrs.Load()
	}

	// --- teardown ---
	for _, c := range clients {
		c.close()
	}
	gorFinal := -1
	if inProcess {
		server.Close()
		httpSrv.Close()
		time.Sleep(2 * time.Second) // let pion/server goroutines wind down
		gorFinal = runtime.NumGoroutine()
	}

	fmt.Println("\n================= summary =================")
	fmt.Printf("mode:               %s\n", mode)
	fmt.Printf("clients:            target=%d joined=%d active=%d failed=%d\n", *n, len(clients), len(active), failed)
	fmt.Printf("room:               %s\n", *room)
	fmt.Printf("measurement window: %.1fs\n", *dur)
	fmt.Printf("subscription mesh:  %d/%d pairs (complete: %v)\n", established, totalPairs, meshComplete)
	fmt.Printf("total sent:         %d\n", totalSent)
	fmt.Printf("send failures:      %d (in-window writes that returned an error)\n", totalSendFailed)
	fmt.Printf("total recv:         %d (distinct packets sent inside the window)\n", totalRecv)
	fmt.Printf("total expected:     %d (= sum over pairs of publisher sent)\n", totalExpected)
	fmt.Printf("excluded pre-window:%d\n", preWindow)
	fmt.Printf("excluded duplicates:%d\n", dupes)
	fmt.Printf("excluded too late:  %d\n", tooLate)
	fmt.Printf("rejected corrupt:   %d\n", corrupt)
	fmt.Printf("rejected wrong pub: %d\n", misattributed)
	if deliveryBounded {
		fmt.Printf("delivery rate:      %.2f%%\n", delivery)
	} else {
		fmt.Printf("delivery rate:      not a success rate (distinct recv %d, sent %d, raw %.2f%%)\n",
			totalRecv, totalExpected, delivery)
	}
	fmt.Printf("total recv bytes:   %d\n", totalBytes)
	fmt.Printf("dedupe span:        %d packets/pair requested, %d allocated (%.0fs of history at %v), %d bytes/pair, ~%d bytes total\n",
		dedupeSpan, dedupeBits(dedupeSpan), float64(dedupeSpan)*packetInterval.Seconds(), packetInterval,
		dedupeBytes(dedupeSpan), dedupeBytes(dedupeSpan)*uint64(len(active)*(len(active)-1)))
	fmt.Printf("jitter RMS vs 20ms: mean=%.3fms max=%.3fms (sampled %d clients, %d tracks, %d intervals)\n",
		jMean, jMax, min(jitterSampleN, len(active)), jTracks, jSamples)
	fmt.Printf("server error msgs:  %d\n", serverErrTotal)
	if inProcess {
		fmt.Printf("goroutines:         baseline=%d steady=%d final=%d\n", gorBaseline, gorSteady, gorFinal)
	}

	pass := failed == 0 && meshComplete && deliveryBounded && delivery >= 99.0 && delivery <= 100.0 &&
		measurementIsTrustworthy(tooLate, corrupt, misattributed, totalSendFailed)
	if pass {
		fmt.Println("result:             PASS (in-window delivery >= 99% and <= 100%)")
	} else {
		if !measurementIsTrustworthy(tooLate, corrupt, misattributed, totalSendFailed) {
			fmt.Println("result:             FAIL (the measurement is not trustworthy: a packet could not be classified, or an in-window write failed)")
		} else {
			fmt.Println("result:             FAIL (see counters above)")
		}
		os.Exit(1)
	}
}

func formatDelivery(distinct, sent int64) string {
	rate, ok := deliveryRate(distinct, sent)
	if !ok {
		return fmt.Sprintf("raw %.2f%%", rate)
	}
	return fmt.Sprintf("%.2f%%", rate)
}

func min(a, b int) int {
	if a < b {
		return a
	}
	return b
}
