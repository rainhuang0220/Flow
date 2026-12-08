// Package peer wraps a single WebRTC PeerConnection between the SFU and one
// client. A Peer owns the signaling send queue (signaling only, never media),
// ICE candidate trickling and renegotiation serialization.
//
// Dependency rule: peer MUST NOT import router or room (peer <- router <- room).
package peer

import (
	"encoding/json"
	"errors"
	"sync"
	"sync/atomic"

	"github.com/pion/rtcp"
	"github.com/pion/webrtc/v4"
	"github.com/txhy/sfu/internal/config"
	"github.com/txhy/sfu/pkg/logger"
)

// Message is the signaling envelope used on the WebSocket wire.
type Message struct {
	Type string          `json:"type"`
	From string          `json:"from,omitempty"`
	Data json.RawMessage `json:"data,omitempty"`
}

// Peer encapsulates one *webrtc.PeerConnection plus its signaling state.
type Peer struct {
	ID     string
	RoomID string
	Name   string
	// ParticipantID is the control-plane participant. Hosted grants match it.
	// Zero means this peer was not admitted with one, and a hosted room will
	// not forward its media.
	ParticipantID int64

	pc *webrtc.PeerConnection

	// Callbacks. Assign them right after NewPeer, before any negotiation.
	OnTrack                 func(track *webrtc.TrackRemote, receiver *webrtc.RTPReceiver)
	OnICECandidate          func(candidate *webrtc.ICECandidateInit)
	OnConnectionStateChange func(state webrtc.PeerConnectionState)

	mu     sync.Mutex // guards closed + sendCh
	closed bool
	sendCh chan []byte

	negMu              sync.Mutex // serializes all SDP negotiation
	negotiationPending bool

	// initialNegotiated becomes true once the client's first offer has been
	// answered locally. The router must not push server-initiated offers to
	// a peer before that: the client would glare against its own first offer.
	initialNegotiated atomic.Bool

	candMu            sync.Mutex
	remoteDescSet     bool
	pendingCandidates []webrtc.ICECandidateInit
}

// NewPeer creates a Peer with a fresh PeerConnection.
// api is the process-wide factory from ice.Prepare. Nil uses pion defaults,
// which is correct for localhost and for tests that do not advertise a public address.
func NewPeer(id, roomID, name string, cfg *config.WebRTCConfig, api *webrtc.API) (*Peer, error) {
	rtc := webrtc.Configuration{ICEServers: toICEServers(cfg.ICEServers)}
	var pc *webrtc.PeerConnection
	var err error
	if api != nil {
		pc, err = api.NewPeerConnection(rtc)
	} else {
		pc, err = webrtc.NewPeerConnection(rtc)
	}
	if err != nil {
		return nil, err
	}

	p := &Peer{
		ID:     id,
		RoomID: roomID,
		Name:   name,
		pc:     pc,
		sendCh: make(chan []byte, 256),
	}

	pc.OnTrack(func(track *webrtc.TrackRemote, receiver *webrtc.RTPReceiver) {
		if p.OnTrack != nil {
			p.OnTrack(track, receiver)
		}
	})

	pc.OnICECandidate(func(c *webrtc.ICECandidate) {
		if c == nil || p.OnICECandidate == nil {
			return
		}
		init := c.ToJSON()
		p.OnICECandidate(&init)
	})

	pc.OnConnectionStateChange(func(state webrtc.PeerConnectionState) {
		logger.Info("Peer %s connection=%s %s", p.ID, state.String(), mediaPath(pc))
		if p.OnConnectionStateChange != nil {
			p.OnConnectionStateChange(state)
		}
	})

	// The handler runs on pion's operations queue: never block here.
	pc.OnNegotiationNeeded(func() {
		go p.negotiate()
	})

	return p, nil
}

// mediaPath reports ICE and DTLS state plus the selected pair's candidate
// types. Addresses are omitted. A connected peer that later goes
// disconnected has already finished DTLS; the pair types say which UDP
// path stopped answering consent checks.
func mediaPath(pc *webrtc.PeerConnection) string {
	iceState, dtlsState, local, remote := "unknown", "unknown", "none", "none"
	sctp := pc.SCTP()
	if sctp == nil || sctp.Transport() == nil {
		return "ice=" + iceState + " dtls=" + dtlsState + " pair=" + local + "->" + remote
	}
	dtls := sctp.Transport()
	dtlsState = dtls.State().String()
	ice := dtls.ICETransport()
	if ice != nil {
		iceState = ice.State().String()
		if pair, err := ice.GetSelectedCandidatePair(); err == nil && pair != nil {
			if pair.Local != nil {
				local = pair.Local.Typ.String() + "/" + pair.Local.Protocol.String()
			}
			if pair.Remote != nil {
				remote = pair.Remote.Typ.String() + "/" + pair.Remote.Protocol.String()
			}
		}
	}
	return "ice=" + iceState + " dtls=" + dtlsState + " pair=" + local + "->" + remote
}

func toICEServers(in []config.ICEServer) []webrtc.ICEServer {
	out := make([]webrtc.ICEServer, 0, len(in))
	for _, s := range in {
		srv := webrtc.ICEServer{URLs: s.URLs, Username: s.Username}
		if s.Credential != "" {
			srv.Credential = s.Credential
		}
		out = append(out, srv)
	}
	return out
}

// SendChan exposes the outbound signaling queue. The owner (HTTP/WS layer)
// must drain it and write every message to the client's WebSocket.
func (p *Peer) SendChan() <-chan []byte {
	return p.sendCh
}

// SendJSON queues a signaling message {"type": msgType, "data": data}.
func (p *Peer) SendJSON(msgType string, data any) error {
	raw, err := json.Marshal(data)
	if err != nil {
		return err
	}
	return p.SendMessage(Message{Type: msgType, Data: raw})
}

// SendMessage queues a pre-built signaling message.
func (p *Peer) SendMessage(msg Message) error {
	b, err := json.Marshal(msg)
	if err != nil {
		return err
	}
	return p.SendRaw(b)
}

// ErrQueueFull means the signaling queue did not accept the bytes.
// SendRaw still drops that message and returns nil. Chat uses TrySendRaw
// so a full queue is a failure instead of a silent drop.
var ErrQueueFull = errors.New("signaling queue full")

// TrySendRaw queues raw bytes or returns ErrQueueFull without enqueueing.
// A closed peer returns an error as well.
func (p *Peer) TrySendRaw(b []byte) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.closed {
		return errors.New("peer is closed")
	}
	select {
	case p.sendCh <- b:
		return nil
	default:
		return ErrQueueFull
	}
}

// SendRaw queues raw bytes for the client's WebSocket.
// A full queue is dropped and reported as success, matching the historical
// signaling behavior. Callers that must distinguish acceptance use TrySendRaw.
func (p *Peer) SendRaw(b []byte) error {
	err := p.TrySendRaw(b)
	if errors.Is(err, ErrQueueFull) {
		logger.Warn("Peer %s: signaling queue full, dropping message", p.ID)
		return nil
	}
	return err
}

// SendError queues an {"type":"error"} message.
func (p *Peer) SendError(message string) {
	_ = p.SendJSON("error", map[string]string{"message": message})
}

// ProcessOffer handles a client-initiated offer and returns the answer.
func (p *Peer) ProcessOffer(sdp *webrtc.SessionDescription) (*webrtc.SessionDescription, error) {
	p.negMu.Lock()
	defer p.negMu.Unlock()

	if err := p.pc.SetRemoteDescription(*sdp); err != nil {
		return nil, err
	}
	p.markRemoteDescriptionSet()

	answer, err := p.pc.CreateAnswer(nil)
	if err != nil {
		return nil, err
	}
	if err := p.pc.SetLocalDescription(answer); err != nil {
		return nil, err
	}
	p.initialNegotiated.Store(true)
	return &answer, nil
}

// InitialNegotiated reports whether the client's initial offer has been
// answered. Server-initiated offers before that point would glare with the
// client's own first offer.
func (p *Peer) InitialNegotiated() bool {
	return p.initialNegotiated.Load()
}

// ProcessAnswer handles the client's answer to a server-initiated offer.
func (p *Peer) ProcessAnswer(sdp *webrtc.SessionDescription) error {
	p.negMu.Lock()
	err := p.pc.SetRemoteDescription(*sdp)
	if err == nil {
		p.markRemoteDescriptionSet()
	}
	pending := p.negotiationPending
	p.negotiationPending = false
	p.negMu.Unlock()

	// A track was added while we waited for this answer (glare window):
	// the negotiationneeded event was swallowed by the non-stable state,
	// so re-run negotiation now that we are stable again.
	if err == nil && pending {
		go p.negotiate()
	}
	return err
}

func (p *Peer) markRemoteDescriptionSet() {
	p.candMu.Lock()
	pending := p.pendingCandidates
	p.pendingCandidates = nil
	p.remoteDescSet = true
	p.candMu.Unlock()

	for _, c := range pending {
		if err := p.pc.AddICECandidate(c); err != nil {
			logger.Warn("Peer %s: failed to add queued ICE candidate: %v", p.ID, err)
		}
	}
}

// AddICECandidate applies a remote candidate, queueing it until the remote
// description has been set.
func (p *Peer) AddICECandidate(candidate webrtc.ICECandidateInit) error {
	p.candMu.Lock()
	if !p.remoteDescSet {
		p.pendingCandidates = append(p.pendingCandidates, candidate)
		p.candMu.Unlock()
		return nil
	}
	p.candMu.Unlock()
	return p.pc.AddICECandidate(candidate)
}

// negotiate is invoked on negotiationneeded (async) and sends a
// server-initiated offer to the client.
func (p *Peer) negotiate() {
	p.negMu.Lock()
	defer p.negMu.Unlock()

	if p.IsClosed() {
		return
	}
	if p.pc.SignalingState() != webrtc.SignalingStateStable {
		// Glare guard: pion re-fires negotiationneeded once the state
		// settles; the flag is a belt-and-braces reminder.
		p.negotiationPending = true
		return
	}
	p.negotiationPending = false

	offer, err := p.pc.CreateOffer(nil)
	if err != nil {
		logger.Error("Peer %s: CreateOffer failed: %v", p.ID, err)
		return
	}
	if err := p.pc.SetLocalDescription(offer); err != nil {
		logger.Error("Peer %s: SetLocalDescription(offer) failed: %v", p.ID, err)
		return
	}
	logger.Debug("Peer %s: sending server-initiated offer", p.ID)
	if err := p.SendJSON("offer", map[string]any{"sdp": offer}); err != nil {
		logger.Warn("Peer %s: failed to send renegotiation offer: %v", p.ID, err)
	}
}

// --- media-facing helpers used by the router ---

// AddTrack attaches a local track to the PeerConnection.
func (p *Peer) AddTrack(track webrtc.TrackLocal) (*webrtc.RTPSender, error) {
	return p.pc.AddTrack(track)
}

// RemoveTrack detaches a sender from the PeerConnection.
func (p *Peer) RemoveTrack(sender *webrtc.RTPSender) error {
	return p.pc.RemoveTrack(sender)
}

// WriteRTCP writes RTCP packets towards the client.
func (p *Peer) WriteRTCP(pkts ...rtcp.Packet) error {
	return p.pc.WriteRTCP(pkts)
}

// SignalingState returns the current signaling state.
func (p *Peer) SignalingState() webrtc.SignalingState {
	return p.pc.SignalingState()
}

// IsClosed reports whether Close has been called.
// ConnectionState is the media PeerConnection state. It is empty before the
// connection exists.
func (p *Peer) ConnectionState() string {
	if p == nil || p.pc == nil {
		return ""
	}
	return p.pc.ConnectionState().String()
}

func (p *Peer) IsClosed() bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.closed
}

// Close tears down the PeerConnection and closes the signaling queue.
func (p *Peer) Close() {
	p.mu.Lock()
	if p.closed {
		p.mu.Unlock()
		return
	}
	p.closed = true
	close(p.sendCh)
	p.mu.Unlock()

	if err := p.pc.Close(); err != nil {
		logger.Warn("Peer %s: error closing PeerConnection: %v", p.ID, err)
	}
	logger.Info("Peer %s (%s) closed", p.ID, p.Name)
}
