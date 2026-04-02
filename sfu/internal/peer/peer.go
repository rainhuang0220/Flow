package peer

import (
	"context"
	"encoding/json"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/pion/webrtc/v3"
	"github.com/txhy/sfu/internal/config"
	"github.com/txhy/sfu/internal/router"
	"github.com/txhy/sfu/pkg/logger"
)

type Peer struct {
	ID            string
	RoomID        string
	Name          string
	pc            *webrtc.PeerConnection
	router        *router.Router
	config        *config.WebRTCConfig
	ctx           context.Context
	cancel        context.CancelFunc
	subscribe     chan *router.Track
	unsubscribe   chan string
	onTrack       func(track *webrtc.TrackRemote, r *router.Router)
	onMessage     func(from string, data []byte)
	mu            sync.RWMutex
	sendCh        chan []byte
	closed        bool
}

type PeerConfig struct {
	ICEServers []webrtc.ICEServer
}

func NewPeer(id, roomID, name string, cfg *config.WebRTCConfig) (*Peer, error) {
	m := &webrtc.MediaEngine{}
	if err := m.RegisterDefaultCodecs(); err != nil {
		return nil, err
	}

	api := webrtc.API{
		MediaEngine: m,
	}

	pc, err := api.NewPeerConnection(webrtc.Configuration{
		ICEServers: cfg.ICEServers,
	})
	if err != nil {
		return nil, err
	}

	ctx, cancel := context.WithCancel(context.Background())

	p := &Peer{
		ID:          id,
		RoomID:      roomID,
		Name:        name,
		pc:          pc,
		config:      cfg,
		ctx:         ctx,
		cancel:      cancel,
		subscribe:   make(chan *router.Track, 100),
		unsubscribe: make(chan string, 100),
		sendCh:      make(chan []byte, 1000),
	}

	if err := p.setupPeerConnection(); err != nil {
		pc.Close()
		cancel()
		return nil, err
	}

	return p, nil
}

func (p *Peer) setupPeerConnection() error {
	p.pc.OnTrack(func(track *webrtc.TrackRemote, _ *webrtc.RTPReceiver) {
		logger.Debug("Peer %s received track: %s", p.ID, track.Kind())
		if p.onTrack != nil {
			p.onTrack(track, p.router)
		}
	})

	p.pc.OnDataChannel(func(dc *webrtc.DataChannel) {
		logger.Debug("Peer %s received data channel: %s", p.ID, dc.Label())
		p.handleDataChannel(dc)
	})

	p.pc.OnConnectionStateChange(func(state webrtc.PeerConnectionState) {
		logger.Debug("Peer %s connection state: %s", p.ID, state.String())
		if state == webrtc.PeerConnectionStateFailed || state == webrtc.PeerConnectionStateClosed {
			p.Close()
		}
	})

	return nil
}

func (p *Peer) handleDataChannel(dc *webrtc.DataChannel) {
	dc.OnOpen(func() {
		go func() {
			for {
				select {
				case <-p.ctx.Done():
					return
				case data := <-p.sendCh:
					if err := dc.Send(data); err != nil {
						logger.Error("Failed to send data: %v", err)
					}
				}
			}
		}()
	})

	dc.OnMessage(func(msg webrtc.DataChannelMessage) {
		if p.onMessage != nil {
			p.onMessage(p.ID, msg.Data)
		}
	})
}

func (p *Peer) CreateOffer() (*webrtc.SessionDescription, error) {
	offer, err := p.pc.CreateOffer(nil)
	if err != nil {
		return nil, err
	}

	if err := p.pc.SetLocalDescription(offer); err != nil {
		return nil, err
	}

	return &offer, nil
}

func (p *Peer) SetRouter(r *router.Router) {
	p.router = r
}

func (p *Peer) ProcessOffer(sdp *webrtc.SessionDescription) (*webrtc.SessionDescription, error) {
	if err := p.pc.SetRemoteDescription(*sdp); err != nil {
		return nil, err
	}

	answer, err := p.pc.CreateAnswer(nil)
	if err != nil {
		return nil, err
	}

	if err := p.pc.SetLocalDescription(answer); err != nil {
		return nil, err
	}

	return answer, nil
}

func (p *Peer) ProcessAnswer(sdp *webrtc.SessionDescription) error {
	return p.pc.SetRemoteDescription(*sdp)
}

func (p *Peer) AddIceCandidate(candidate *webrtc.ICECandidate) error {
	return p.pc.AddICECandidate(*candidate)
}

func (p *Peer) SendMessage(msgType string, data interface{}) error {
	msg := map[string]interface{}{
		"type": msgType,
		"from": p.ID,
		"data": data,
	}
	bytes, err := json.Marshal(msg)
	if err != nil {
		return err
	}
	select {
	case p.sendCh <- bytes:
	default:
		logger.Warn("Send channel full for peer %s", p.ID)
	}
	return nil
}

func (p *Peer) BroadcastToRoom(msgType string, data interface{}) error {
	return p.router.Broadcast(p.ID, msgType, data)
}

func (p *Peer) Close() {
	p.mu.Lock()
	if p.closed {
		p.mu.Unlock()
		return
	}
	p.closed = true
	p.mu.Unlock()

	p.cancel()

	if p.router != nil {
		p.router.RemovePeer(p.ID)
	}

	if p.pc != nil {
		p.pc.Close()
	}

	close(p.sendCh)
	logger.Info("Peer %s closed", p.ID)
}

func (p *Peer) IsClosed() bool {
	p.mu.RLock()
	defer p.mu.RUnlock()
	return p.closed
}

func (p *Peer) GetStats() map[string]interface{} {
	stats := make(map[string]interface{})
	stats["id"] = p.ID
	stats["room_id"] = p.RoomID
	stats["name"] = p.Name
	stats["closed"] = p.IsClosed()
	return stats
}

type Message struct {
	Type string          `json:"type"`
	From string          `json:"from"`
	Data json.RawMessage `json:"data"`
}
