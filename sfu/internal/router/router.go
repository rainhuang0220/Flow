package router

import (
	"context"
	"encoding/json"
	"sync"
	"time"

	"github.com/pion/rtcp"
	"github.com/pion/rtp"
	"github.com/pion/webrtc/v3"
	"github.com/txhy/sfu/internal/config"
	"github.com/txhy/sfu/internal/peer"
	"github.com/txhy/sfu/pkg/logger"
)

type Track struct {
	ID       string
	PID      string
	Label    string
	Kind     webrtc.RTPCodecType
	SSRC     uint32
	Muted    bool
	Layer    int
	 simulcast bool
}

type Router struct {
	ID         string
	config     *config.WebRTCConfig
	mu         sync.RWMutex
	peers      map[string]*peer.Peer
	tracks     map[string]*Track
	ctx        context.Context
	cancel     context.CancelFunc
	onPacket   func(track *Track, pkt *rtp.Packet)
}

func NewRouter(id string, cfg *config.WebRTCConfig) *Router {
	ctx, cancel := context.WithCancel(context.Background())
	return &Router{
		ID:      id,
		config:  cfg,
		peers:   make(map[string]*peer.Peer),
		tracks:  make(map[string]*Track),
		ctx:     ctx,
	}
}

func (r *Router) AddPeer(p *peer.Peer) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.peers[p.ID] = p
	p.SetRouter(r)
	logger.Debug("Router %s: peer %s joined, total peers: %d", r.ID, p.ID, len(r.peers))
}

func (r *Router) RemovePeer(peerID string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	delete(r.peers, peerID)

	for trackID, track := range r.tracks {
		if track.PID == peerID {
			delete(r.tracks, trackID)
		}
	}

	logger.Debug("Router %s: peer %s left, total peers: %d, tracks: %d",
		r.ID, peerID, len(r.peers), len(r.tracks))
}

func (r *Router) AddTrack(track *Track) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.tracks[track.ID] = track
	logger.Debug("Router %s: track %s added by peer %s", r.ID, track.ID, track.PID)
}

func (r *Router) RemoveTrack(trackID string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	delete(r.tracks, trackID)
	logger.Debug("Router %s: track %s removed", r.ID, trackID)
}

func (r *Router) GetTracks() []*Track {
	r.mu.RLock()
	defer r.mu.RUnlock()
	tracks := make([]*Track, 0, len(r.tracks))
	for _, t := range r.tracks {
		tracks = append(tracks, t)
	}
	return tracks
}

func (r *Router) GetPeers() map[string]*peer.Peer {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return r.peers
}

func (r *Router) Broadcast(fromPID, msgType string, data interface{}) error {
	r.mu.RLock()
	defer r.mu.RUnlock()

	msg := map[string]interface{}{
		"type": msgType,
		"from": fromPID,
		"data": data,
	}
	bytes, err := json.Marshal(msg)
	if err != nil {
		return err
	}

	for pid, p := range r.peers {
		if pid != fromPID {
			select {
			case p.sendCh <- bytes:
			default:
				logger.Warn("Failed to send to peer %s, channel full", pid)
			}
		}
	}
	return nil
}

func (r *Router) ForwardPacket(trackID string, pkt *rtp.Packet, excludePID string) {
	r.mu.RLock()
	defer r.mu.RUnlock()

	track, ok := r.tracks[trackID]
	if !ok {
		return
	}

	for pid, p := range r.peers {
		if pid == excludePID {
			continue
		}

		if r.shouldForwardToPeer(track, p) {
			select {
			case p.sendCh <- marshalRTPPacket(pkt):
			default:
			}
		}
	}
}

func (r *Router) shouldForwardToPeer(track *Track, p *peer.Peer) bool {
	return true
}

func (r *Router) HandleRTCP(pkts []rtcp.Packet, fromPID string) {
	for _, pkt := range pkts {
		switch p := pkt.(type) {
		case *rtcp.PictureLossIndication:
			r.handlePLI(p, fromPID)
		case *rtcp.ReceiverReport:
			r.handleReceiverReport(p, fromPID)
		case *rtcp.TransportWideCC:
			r.handleTWCC(p, fromPID)
		case *rtcp.Remb:
			r.handleREMB(p, fromPID)
		}
	}
}

func (r *Router) handlePLI(pli *rtcp.PictureLossIndication, fromPID string) {
	r.mu.RLock()
	defer r.mu.RUnlock()

	for pid, p := range r.peers {
		if pid != fromPID {
			p.SendMessage("pli", map[string]interface{}{
				"sender": fromPID,
			})
		}
	}
}

func (r *Router) handleReceiverReport(rr *rtcp.ReceiverReport, fromPID string) {
}

func (r *Router) handleTWCC(twcc *rtcp.TransportWideCC, fromPID string) {
	if !r.config.TWCCEnabled {
		return
	}
}

func (r *Router) handleREMB(remb *rtcp.Remb, fromPID string) {
	if !r.config.REMBEnabled {
		return
	}
}

func (r *Router) Close() {
	r.cancel()
	logger.Info("Router %s closed", r.ID)
}

type RTPPacket struct {
	Header  rtp.Header
	Payload []byte
}

func marshalRTPPacket(pkt *rtp.Packet) []byte {
	bytes, err := pkt.Marshal()
	if err != nil {
		return nil
	}
	return bytes
}
