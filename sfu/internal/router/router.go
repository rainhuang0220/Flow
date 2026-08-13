// Package router implements the media plane of the SFU: per-room track
// distribution. For every published TrackRemote it creates one
// TrackLocalStaticRTP per subscriber, pumps RTP from publisher to
// subscribers, and relays PLI/FIR from subscribers back to the publisher.
//
// Dependency rule: router may import peer, never room.
package router

import (
	"io"
	"strconv"
	"sync"

	"github.com/pion/rtcp"
	"github.com/pion/webrtc/v4"
	"github.com/txhy/sfu/internal/peer"
	"github.com/txhy/sfu/pkg/logger"
)

// subscription is one subscriber's view of a published track.
type subscription struct {
	local  *webrtc.TrackLocalStaticRTP
	sender *webrtc.RTPSender
}

// trackState is one published track and all its subscriptions.
type trackState struct {
	id          string // unique track id: <publisherID>-<ssrc>
	publisherID string
	ssrc        webrtc.SSRC
	remote      *webrtc.TrackRemote
	kind        webrtc.RTPCodecType

	mu   sync.RWMutex // guards subs
	subs map[string]*subscription
}

// Router distributes tracks between the peers of one room.
type Router struct {
	ID string

	mu     sync.RWMutex // guards peers + tracks
	peers  map[string]*peer.Peer
	tracks map[string]*trackState
	closed bool
}

// NewRouter creates an empty room router.
func NewRouter(id string) *Router {
	return &Router{
		ID:     id,
		peers:  make(map[string]*peer.Peer),
		tracks: make(map[string]*trackState),
	}
}

// AddPeer registers a peer. Existing tracks are NOT subscribed
// automatically: call SubscribePeer once the peer's initial negotiation
// has completed.
func (r *Router) AddPeer(p *peer.Peer) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.peers[p.ID] = p
	logger.Debug("Router %s: peer %s registered (%d peers)", r.ID, p.ID, len(r.peers))
}

// RemovePeer unregisters a peer: its published tracks are removed from every
// subscriber's PeerConnection, and its own subscriptions are dropped.
func (r *Router) RemovePeer(peerID string) {
	r.mu.Lock()
	if _, ok := r.peers[peerID]; !ok {
		r.mu.Unlock()
		return
	}
	delete(r.peers, peerID)

	// Tracks published by the leaving peer: detach from all subscribers.
	for id, ts := range r.tracks {
		if ts.publisherID != peerID {
			continue
		}
		ts.mu.Lock()
		for subID, sub := range ts.subs {
			if subPeer, ok := r.peers[subID]; ok {
				if err := subPeer.RemoveTrack(sub.sender); err != nil {
					logger.Debug("Router %s: RemoveTrack on %s failed: %v", r.ID, subID, err)
				}
			}
		}
		ts.mu.Unlock()
		delete(r.tracks, id)
		logger.Debug("Router %s: track %s removed (publisher left)", r.ID, id)
	}

	// Tracks the leaving peer subscribed to: just drop the subscription;
	// the peer's own PeerConnection is closed by its owner.
	for _, ts := range r.tracks {
		ts.mu.Lock()
		delete(ts.subs, peerID)
		ts.mu.Unlock()
	}
	remaining := len(r.peers)
	r.mu.Unlock()

	logger.Info("Router %s: peer %s removed (%d peers left)", r.ID, peerID, remaining)
}

// SubscribePeer attaches every existing track (not published by p) to p's
// PeerConnection. Call it after p's initial offer has been answered.
func (r *Router) SubscribePeer(p *peer.Peer) {
	r.mu.RLock()
	tracks := make([]*trackState, 0, len(r.tracks))
	for _, ts := range r.tracks {
		if ts.publisherID != p.ID {
			tracks = append(tracks, ts)
		}
	}
	r.mu.RUnlock()

	for _, ts := range tracks {
		r.addSubscription(ts, p)
	}
}

// AddTrack registers a track newly published by p and subscribes every
// other peer in the room to it.
func (r *Router) AddTrack(publisher *peer.Peer, remote *webrtc.TrackRemote, receiver *webrtc.RTPReceiver) {
	ts := &trackState{
		id:          trackID(publisher.ID, remote.SSRC()),
		publisherID: publisher.ID,
		ssrc:        remote.SSRC(),
		remote:      remote,
		kind:        remote.Kind(),
		subs:        make(map[string]*subscription),
	}

	r.mu.Lock()
	if r.closed {
		r.mu.Unlock()
		return
	}
	if _, dup := r.tracks[ts.id]; dup {
		r.mu.Unlock()
		return
	}
	r.tracks[ts.id] = ts
	peers := make([]*peer.Peer, 0, len(r.peers))
	for id, other := range r.peers {
		// Skip peers that have not finished their initial negotiation:
		// pushing a server offer now would glare with their first offer.
		// SubscribePeer (run right after their answer) attaches every
		// existing track, so they miss nothing.
		if id != publisher.ID && other.InitialNegotiated() {
			peers = append(peers, other)
		}
	}
	r.mu.Unlock()

	for _, other := range peers {
		r.addSubscription(ts, other)
	}

	logger.Info("Router %s: track %s (%s) published by %s, %d subscriber(s)",
		r.ID, ts.id, ts.kind, publisher.ID, len(peers))

	go r.forwardLoop(ts)
	go drainReceiverRTCP(receiver)
}

// addSubscription creates a TrackLocalStaticRTP for ts on sub's
// PeerConnection and nudges the publisher for a keyframe.
//
// The streamID is set to the publisher's peer ID so clients can associate
// incoming streams with the participant list (track.StreamID()).
func (r *Router) addSubscription(ts *trackState, sub *peer.Peer) {
	// Hold ts.mu across check+attach: SubscribePeer can run on every client
	// offer, and without dedupe a second call would AddTrack the same track
	// onto the subscriber's PeerConnection twice.
	ts.mu.Lock()
	if _, ok := ts.subs[sub.ID]; ok {
		ts.mu.Unlock()
		return
	}

	local, err := webrtc.NewTrackLocalStaticRTP(
		remoteCodec(ts.remote),
		ts.id,
		ts.publisherID,
	)
	if err != nil {
		ts.mu.Unlock()
		logger.Error("Router %s: NewTrackLocalStaticRTP failed: %v", r.ID, err)
		return
	}

	sender, err := sub.AddTrack(local)
	if err != nil {
		ts.mu.Unlock()
		logger.Error("Router %s: AddTrack for subscriber %s failed: %v", r.ID, sub.ID, err)
		return
	}

	ts.subs[sub.ID] = &subscription{local: local, sender: sender}
	ts.mu.Unlock()

	go r.forwardRTCP(ts, sub, sender)

	// Nudge the publisher for a keyframe so the new subscriber can start
	// decoding immediately instead of waiting for the next periodic IDR.
	publisher := r.publisherPeer(ts.publisherID)
	if publisher != nil {
		pli := &rtcp.PictureLossIndication{MediaSSRC: uint32(ts.ssrc)}
		if err := publisher.WriteRTCP(pli); err != nil {
			logger.Debug("Router %s: initial PLI to %s failed: %v", r.ID, ts.publisherID, err)
		}
	}
}

// forwardLoop pumps RTP from the published TrackRemote to every
// subscriber's TrackLocal. It ends when the publisher's connection closes
// (ReadRTP errors out).
func (r *Router) forwardLoop(ts *trackState) {
	for {
		pkt, _, err := ts.remote.ReadRTP()
		if err != nil {
			logger.Debug("Router %s: read loop for track %s ended: %v", r.ID, ts.id, err)
			return
		}

		ts.mu.RLock()
		for subID, sub := range ts.subs {
			if err := sub.local.WriteRTP(pkt); err != nil && err != io.ErrClosedPipe {
				logger.Debug("Router %s: write to %s failed: %v", r.ID, subID, err)
			}
		}
		ts.mu.RUnlock()
	}
}

// forwardRTCP reads RTCP from a subscriber's sender and relays PLI/FIR to
// the publisher, rewriting the media SSRC back to the published track's
// original SSRC.
func (r *Router) forwardRTCP(ts *trackState, sub *peer.Peer, sender *webrtc.RTPSender) {
	for {
		pkts, _, err := sender.ReadRTCP()
		if err != nil {
			return
		}
		if sub.IsClosed() {
			return
		}

		var fwd []rtcp.Packet
		for _, pkt := range pkts {
			switch p := pkt.(type) {
			case *rtcp.PictureLossIndication:
				p.MediaSSRC = uint32(ts.ssrc)
				fwd = append(fwd, p)
			case *rtcp.FullIntraRequest:
				for i := range p.FIR {
					p.FIR[i].SSRC = uint32(ts.ssrc)
				}
				fwd = append(fwd, p)
			}
		}
		if len(fwd) == 0 {
			continue
		}

		if publisher := r.publisherPeer(ts.publisherID); publisher != nil {
			if err := publisher.WriteRTCP(fwd...); err != nil {
				logger.Debug("Router %s: forward PLI/FIR to %s failed: %v", r.ID, ts.publisherID, err)
			}
		}
	}
}

// drainReceiverRTCP keeps the publisher-side receiver RTCP buffer drained
// (sender reports etc. are not needed by this SFU).
func drainReceiverRTCP(receiver *webrtc.RTPReceiver) {
	for {
		if _, _, err := receiver.ReadRTCP(); err != nil {
			return
		}
	}
}

func (r *Router) publisherPeer(publisherID string) *peer.Peer {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return r.peers[publisherID]
}

// GetPeer returns a registered peer by ID.
func (r *Router) GetPeer(id string) *peer.Peer {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return r.peers[id]
}

// Peers returns a snapshot of all registered peers.
func (r *Router) Peers() []*peer.Peer {
	r.mu.RLock()
	defer r.mu.RUnlock()
	peers := make([]*peer.Peer, 0, len(r.peers))
	for _, p := range r.peers {
		peers = append(peers, p)
	}
	return peers
}

// BroadcastExcept queues a signaling message to every peer except excludeID.
func (r *Router) BroadcastExcept(excludeID, msgType string, data any) {
	for _, p := range r.Peers() {
		if p.ID == excludeID {
			continue
		}
		if err := p.SendJSON(msgType, data); err != nil {
			logger.Debug("Router %s: broadcast to %s failed: %v", r.ID, p.ID, err)
		}
	}
}

// TrackCount returns the number of published tracks (for diagnostics).
func (r *Router) TrackCount() int {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return len(r.tracks)
}

// Close shuts the router down. PeerConnections are owned and closed by the
// peers' owners; the read loops end when those connections close.
func (r *Router) Close() {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.closed = true
	r.tracks = make(map[string]*trackState)
	r.peers = make(map[string]*peer.Peer)
	logger.Info("Router %s closed", r.ID)
}

func trackID(publisherID string, ssrc webrtc.SSRC) string {
	return publisherID + "-" + strconv.FormatUint(uint64(ssrc), 10)
}

func remoteCodec(remote *webrtc.TrackRemote) webrtc.RTPCodecCapability {
	return webrtc.RTPCodecCapability{MimeType: remote.Codec().MimeType}
}
