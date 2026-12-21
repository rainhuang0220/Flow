// Package router implements the media plane of the SFU: per-room track
// distribution. For every published TrackRemote it creates one
// TrackLocalStaticRTP per subscriber, pumps RTP from publisher to
// subscribers, and relays PLI/FIR from subscribers back to the publisher.
//
// Simulcast: the layers of one published source (same publisher, same msid
// stream/track ID, same kind — i.e. one browser MID) are grouped into a
// single trackState keyed by RID. Every layer has its own read pump; a
// subscription carries the RID of the layer it currently forwards. New
// subscribers default to the highest-ranked layer; a subscriber that never
// sent set-layer (not pinned) is upgraded automatically when a higher layer
// arrives.
//
// Dependency rule: router may import peer, never room.
package router

import (
	"fmt"
	"io"
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	"github.com/pion/rtcp"
	"github.com/pion/rtp"
	"github.com/pion/webrtc/v4"
	"github.com/txhy/sfu/internal/peer"
	"github.com/txhy/sfu/pkg/logger"
)

// layerState is one simulcast layer of a published source: its own
// TrackRemote and read pump. A non-simulcast track has exactly one layer,
// keyed by the empty RID.
type layerState struct {
	rid    string
	ssrc   webrtc.SSRC
	remote *webrtc.TrackRemote

	// Read counters for this publisher layer. Grant drops are packets read
	// and then discarded because the room policy does not allow the publisher.
	readN     atomic.Uint64
	grantDrop atomic.Uint64
	lastSeq   atomic.Uint32
}

// subscription is one subscriber's view of a published track.
type subscription struct {
	local  *webrtc.TrackLocalStaticRTP
	sender *webrtc.RTPSender

	// layer is the RID currently forwarded. wanted is the RID requested by a
	// higher layer arriving or by set-layer. They differ until the wanted
	// layer produces a keyframe, so the decoder is not handed a delta frame
	// from another sequence space.
	layer  string
	wanted string
	pinned bool
	cont   streamContinuity

	// Per-subscriber forward counters. handed is a packet accepted for this
	// subscriber; skipped is one read but not handed (sequence or layer).
	// wrote and writeErr are the TrackLocal write results.
	handed   atomic.Uint64
	skipped  atomic.Uint64
	wrote    atomic.Uint64
	writeErr atomic.Uint64
	lastIn   atomic.Uint32
	lastOut  atomic.Uint32
	fail     atomic.Value // writeFail, set on the first write error only
}

type writeFail struct {
	At    int64
	Text  string
	State string
}

// trackState is one published source (all its simulcast layers) and all
// its subscriptions.
type trackState struct {
	id           string // subscriber-visible track id: <publisherID>-<first layer ssrc>
	publisherID  string
	publisherPID int64
	kind         webrtc.RTPCodecType
	codec        webrtc.RTPCodecCapability

	mu     sync.RWMutex // guards subs + layers
	subs   map[string]*subscription
	layers map[string]*layerState
}

// Router distributes tracks between the peers of one room.
type Router struct {
	ID string

	mu     sync.RWMutex // guards peers + tracks
	peers  map[string]*peer.Peer
	tracks map[string]*trackState
	closed bool

	// policy is read on the forward path and replaced as a whole value.
	policy    atomic.Value // MediaPolicy
	held      sync.Map     // publication -> struct{}, cleared only by new intent or peer removal
	dropped   atomic.Uint64
	forwarded atomic.Uint64

	pliMu   sync.Mutex
	lastPLI map[webrtc.SSRC]time.Time

	// Trace is off until EnableTrace. The forward path only loads traceUntil.
	// Buckets and events use traceMu, never r.mu, and never do I/O.
	traceUntil atomic.Int64
	traceGen   atomic.Uint64
	traceMu    sync.Mutex
	buckets    []TraceTick
	events     []TraceEvent
	firstFail  writeFail
	failTrack  string
	failSub    string
}

// NewRouter creates an empty room router.
func NewRouter(id string) *Router {
	r := &Router{
		ID:     id,
		peers:  make(map[string]*peer.Peer),
		tracks: make(map[string]*trackState),
	}
	r.policy.Store(MediaPolicy{})
	return r
}

// AddPeer registers a peer. Existing tracks are NOT subscribed
// automatically: call SubscribePeer once the peer's initial negotiation
// has completed.
func (r *Router) AddPeer(p *peer.Peer) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.peers[p.ID] = p
	r.holdIfPaused(p, r.current())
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
	r.held.Delete(publication{peerID, webrtc.RTPCodecTypeAudio})
	r.held.Delete(publication{peerID, webrtc.RTPCodecTypeVideo})

	// Copy the lifecycle facts under the lock, then record them after the
	// lock is released. The trace buffer must not be touched while r.mu is held.
	var events []TraceEvent
	now := time.Now().UnixMilli()

	// Tracks published by the leaving peer: detach from all subscribers.
	// All layers of the source go away with the trackState; the per-layer
	// read pumps end when the publisher's connection is closed by its owner.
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
			events = append(events, TraceEvent{At: now, Kind: "sub-removed", Track: ts.id, Publisher: ts.publisherID, Subscriber: subID})
			_ = sub
		}
		for _, ls := range ts.layers {
			events = append(events, TraceEvent{At: now, Kind: "track-removed", Track: ts.id, Publisher: ts.publisherID, InSSRC: uint32(ls.ssrc)})
		}
		ts.mu.Unlock()
		delete(r.tracks, id)
		logger.Debug("Router %s: track %s removed (publisher left)", r.ID, id)
	}

	// Tracks the leaving peer subscribed to: just drop the subscription;
	// the peer's own PeerConnection is closed by its owner.
	for _, ts := range r.tracks {
		ts.mu.Lock()
		if _, ok := ts.subs[peerID]; ok {
			events = append(events, TraceEvent{At: now, Kind: "sub-removed", Track: ts.id, Publisher: ts.publisherID, Subscriber: peerID})
			delete(ts.subs, peerID)
		}
		ts.mu.Unlock()
	}
	remaining := len(r.peers)
	r.mu.Unlock()
	r.noteEvents(events)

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
		if !r.allowed(ts, r.current()) {
			continue
		}
		r.addSubscription(ts, p)
	}
}

// AddTrack registers a track newly published by p. Simulcast layers of an
// already-known source are merged into its trackState (grouped by
// publisher + msid + kind, layered by RID); a brand-new source is
// subscribed by every other peer in the room.
func (r *Router) AddTrack(publisher *peer.Peer, remote *webrtc.TrackRemote, receiver *webrtc.RTPReceiver) {
	rid := remote.RID()
	key := trackKey(publisher.ID, remote)

	r.mu.Lock()
	if r.closed {
		r.mu.Unlock()
		return
	}
	ts, exists := r.tracks[key]
	if !exists {
		ts = &trackState{
			id:           trackID(publisher.ID, remote.SSRC()),
			publisherID:  publisher.ID,
			publisherPID: publisher.ParticipantID,
			kind:         remote.Kind(),
			codec:        remoteCodec(remote),
			subs:         make(map[string]*subscription),
			layers:       make(map[string]*layerState),
		}
		r.tracks[key] = ts
	}
	r.mu.Unlock()

	ls := &layerState{rid: rid, ssrc: remote.SSRC(), remote: remote}
	ts.mu.Lock()
	if _, dup := ts.layers[rid]; dup {
		ts.mu.Unlock()
		return
	}
	ts.layers[rid] = ls
	layerCount := len(ts.layers)
	ts.mu.Unlock()
	if exists {
		r.noteEvents([]TraceEvent{{
			At: time.Now().UnixMilli(), Kind: "layer-added",
			Track: ts.id, Publisher: ts.publisherID, InSSRC: uint32(ls.ssrc),
		}})
	} else {
		r.noteEvents([]TraceEvent{{
			At: time.Now().UnixMilli(), Kind: "track-added",
			Track: ts.id, Publisher: ts.publisherID, InSSRC: uint32(ls.ssrc),
		}})
	}

	if !exists {
		peers := []*peer.Peer{}
		if r.allowed(ts, r.current()) {
			r.mu.RLock()
			peers = make([]*peer.Peer, 0, len(r.peers))
			for id, other := range r.peers {
				// Skip peers that have not finished their initial negotiation:
				// pushing a server offer now would glare with their first offer.
				// SubscribePeer (run right after their answer) attaches every
				// existing track, so they miss nothing.
				if id != publisher.ID && other.InitialNegotiated() {
					peers = append(peers, other)
				}
			}
			r.mu.RUnlock()

			for _, other := range peers {
				r.addSubscription(ts, other)
			}
		}

		logger.Info("Router %s: track %s (%s) published by %s, %d subscriber(s)",
			r.ID, ts.id, ts.kind, publisher.ID, len(peers))
	} else {
		// A new layer of a known source: subscribers that never pinned a
		// layer ride the highest available one, so upgrade them now.
		upgraded := r.upgradeUnpinned(ts, ls)
		if upgraded > 0 {
			logger.Debug("Router %s: %d subscriber(s) of %s auto-upgraded to layer %q",
				r.ID, upgraded, ts.id, rid)
		}
		logger.Info("Router %s: track %s gained layer %q (ssrc=%d), %d layer(s) total",
			r.ID, ts.id, rid, ls.ssrc, layerCount)
	}

	go r.forwardLayerLoop(ts, ls)
	go drainReceiverRTCP(receiver, rid)
}

// upgradeUnpinned moves every unpinned subscription of ts to ls when ls
// outranks their current layer, and nudges the publisher for a keyframe on
// the new layer. Returns the number of upgraded subscriptions.
func (r *Router) upgradeUnpinned(ts *trackState, ls *layerState) int {
	ts.mu.Lock()
	upgraded := 0
	for _, sub := range ts.subs {
		current := sub.wanted
		if current == "" {
			current = sub.layer
		}
		if sub.pinned || layerRank(ls.rid) <= layerRank(current) {
			continue
		}
		sub.wanted = ls.rid
		upgraded++
	}
	ts.mu.Unlock()

	if upgraded > 0 {
		r.pliToPublisher(ts.publisherID, ls.ssrc)
	}
	return upgraded
}

// SetLayer pins subscriberID's subscription of every matching track
// published by publisherID to the layer with the given RID, and nudges the
// publisher for a keyframe on that layer. It is an error to name a
// publisher with no tracks in the room or a layer the publisher does not
// have.
func (r *Router) SetLayer(subscriberID, publisherID, rid string) error {
	r.mu.RLock()
	tracks := make([]*trackState, 0, len(r.tracks))
	for _, ts := range r.tracks {
		if ts.publisherID == publisherID {
			tracks = append(tracks, ts)
		}
	}
	r.mu.RUnlock()

	if len(tracks) == 0 {
		return fmt.Errorf("unknown publisher %q", publisherID)
	}

	switched := false
	layerKnown := false
	for _, ts := range tracks {
		ts.mu.Lock()
		ls, hasLayer := ts.layers[rid]
		sub, hasSub := ts.subs[subscriberID]
		if hasLayer {
			layerKnown = true
		}
		if hasLayer && hasSub {
			sub.wanted = rid
			sub.pinned = true
			switched = true
		}
		ts.mu.Unlock()

		if hasLayer && hasSub {
			// Nudge the publisher so the new layer starts with a keyframe
			// and the subscriber can decode after a short blackout instead
			// of waiting for the next periodic IDR.
			r.pliToPublisher(publisherID, ls.ssrc)
		}
	}

	switch {
	case !layerKnown:
		return fmt.Errorf("unknown layer %q for publisher %q", rid, publisherID)
	case !switched:
		return fmt.Errorf("peer %q is not subscribed to publisher %q", subscriberID, publisherID)
	}
	return nil
}

// LayerCount returns the number of registered simulcast layers across all
// of a publisher's tracks (for diagnostics and tests).
func (r *Router) LayerCount(publisherID string) int {
	r.mu.RLock()
	tracks := make([]*trackState, 0, len(r.tracks))
	for _, ts := range r.tracks {
		if ts.publisherID == publisherID {
			tracks = append(tracks, ts)
		}
	}
	r.mu.RUnlock()

	n := 0
	for _, ts := range tracks {
		ts.mu.RLock()
		n += len(ts.layers)
		ts.mu.RUnlock()
	}
	return n
}

// addSubscription creates a TrackLocalStaticRTP for ts on sub's
// PeerConnection, defaulting to the highest-ranked known layer, and nudges
// the publisher for a keyframe on that layer.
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

	layer := highestLayerRIDLocked(ts)
	ls := ts.layers[layer]

	local, err := webrtc.NewTrackLocalStaticRTP(
		ts.codec,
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

	subscription := &subscription{local: local, sender: sender, layer: layer, wanted: layer}
	ts.subs[sub.ID] = subscription
	ts.mu.Unlock()
	r.noteEvents([]TraceEvent{{
		At: time.Now().UnixMilli(), Kind: "sub-added",
		Track: ts.id, Publisher: ts.publisherID, Subscriber: sub.ID,
	}})

	go r.forwardRTCP(ts, sub, subscription)

	// Nudge the publisher for a keyframe so the new subscriber can start
	// decoding immediately instead of waiting for the next periodic IDR.
	if ls != nil {
		r.pliToPublisher(ts.publisherID, ls.ssrc)
	}
}

// The inbound and outbound PeerConnections negotiate extension IDs and MIDs
// independently. In particular the sender's video MID can denote audio at
// a receive-only peer. TrackLocalStaticRTP rewrites SSRC and payload type,
// but otherwise copies these extensions. Demux by the signaled outbound
// SSRC instead. RID has already selected the source layer; transport sequence
// numbers also belong to the incoming hop, not to a subscriber's connection.
func clearSourceExtensions(h *rtp.Header) {
	h.Extension = false
	h.ExtensionProfile = 0
	h.Extensions = nil
}

// forwardLayerLoop pumps RTP from one layer's TrackRemote to every
// subscriber currently selecting that layer. It ends when the publisher's
// connection closes (ReadRTP errors out).
func (r *Router) forwardLayerLoop(ts *trackState, ls *layerState) {
	for {
		pkt, _, err := ls.remote.ReadRTP()
		if err != nil {
			logger.Debug("Router %s: read loop for track %s layer %q ended: %v", r.ID, ts.id, ls.rid, err)
			return
		}
		videoTrace := ts.kind == webrtc.RTPCodecTypeVideo && r.tracing()
		if videoTrace || ts.kind == webrtc.RTPCodecTypeAudio {
			ls.readN.Add(1)
			ls.lastSeq.Store(uint32(pkt.SequenceNumber))
		}

		// Check the grant for this packet. A holder change detaches the old
		// subscriptions before it attaches the new ones, so this drop and that
		// detach do not both write.
		if !r.allowed(ts, r.current()) {
			r.dropped.Add(1)
			if videoTrace {
				ls.grantDrop.Add(1)
			}
			continue
		}

		type pending struct {
			id     string
			local  *webrtc.TrackLocalStaticRTP
			sub    *subscription
			layer  string
			wanted string
		}
		ts.mu.RLock()
		ready := make([]pending, 0, len(ts.subs))
		for subID, sub := range ts.subs {
			if sub.layer != ls.rid && sub.wanted != ls.rid {
				continue
			}
			ready = append(ready, pending{id: subID, local: sub.local, sub: sub, layer: sub.layer, wanted: sub.wanted})
		}
		ts.mu.RUnlock()

		clearSourceExtensions(&pkt.Header)
		key := layerSwitchAllowed(pkt.Payload)
		for _, item := range ready {
			out, ok := item.sub.cont.accept(ls.rid, item.wanted, pkt, key)
			if !ok {
				if videoTrace {
					item.sub.skipped.Add(1)
				}
				continue
			}
			if videoTrace {
				item.sub.handed.Add(1)
				item.sub.lastIn.Store(uint32(pkt.SequenceNumber))
				item.sub.lastOut.Store(uint32(out.SequenceNumber))
			}
			if item.layer != ls.rid && item.wanted == ls.rid {
				ts.mu.Lock()
				if item.sub.wanted == ls.rid {
					item.sub.layer = ls.rid
				}
				ts.mu.Unlock()
			}
			if err := item.local.WriteRTP(out); err != nil {
				if videoTrace && item.sub.writeErr.Add(1) == 1 {
					item.sub.fail.Store(writeFail{At: time.Now().UnixMilli(), Text: err.Error(), State: r.peerState(item.id)})
				}
				if err != io.ErrClosedPipe {
					logger.Debug("Router %s: write to %s failed: %v", r.ID, item.id, err)
				}
				continue
			}
			if videoTrace {
				item.sub.wrote.Add(1)
			}
			r.forwarded.Add(1)
		}
	}
}

// forwardRTCP reads RTCP from a subscriber's sender and relays PLI/FIR to
// the publisher, rewriting the media SSRC to the SSRC of the layer the
// subscriber currently receives.
func (r *Router) forwardRTCP(ts *trackState, subPeer *peer.Peer, sub *subscription) {
	for {
		pkts, _, err := sub.sender.ReadRTCP()
		if err != nil {
			return
		}
		if subPeer.IsClosed() {
			return
		}

		// NACK is not in this switch. A subscriber cannot pull an unauthorized
		// publisher back onto the forward path by asking for a retransmission.
		if !r.allowed(ts, r.current()) {
			continue
		}

		ts.mu.RLock()
		ls := ts.layers[sub.layer]
		ts.mu.RUnlock()
		if ls == nil {
			continue
		}

		var fwd []rtcp.Packet
		for _, pkt := range pkts {
			switch p := pkt.(type) {
			case *rtcp.PictureLossIndication:
				p.MediaSSRC = uint32(ls.ssrc)
				fwd = append(fwd, p)
			case *rtcp.FullIntraRequest:
				for i := range p.FIR {
					p.FIR[i].SSRC = uint32(ls.ssrc)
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

// drainReceiverRTCP keeps the publisher-side receiver RTCP buffer of one
// layer drained (sender reports etc. are not needed by this SFU). It reads
// per RID: on a multi-layer receiver the plain Read logs an error and only
// drains the first track. A non-simulcast layer has rid "" and matches its
// single track the same way.
func drainReceiverRTCP(receiver *webrtc.RTPReceiver, rid string) {
	for {
		if _, _, err := receiver.ReadSimulcastRTCP(rid); err != nil {
			return
		}
	}
}

// pliToPublisher asks the publisher for a keyframe on the given layer SSRC.
func (r *Router) pliToPublisher(publisherID string, ssrc webrtc.SSRC) {
	publisher := r.publisherPeer(publisherID)
	if publisher == nil {
		return
	}
	if !r.allowPLI(ssrc) {
		return
	}
	pli := &rtcp.PictureLossIndication{MediaSSRC: uint32(ssrc)}
	if err := publisher.WriteRTCP(pli); err != nil {
		logger.Debug("Router %s: PLI to %s failed: %v", r.ID, publisherID, err)
	}
}

// allowPLI collapses a burst of keyframe requests for one layer into one.
// Three hundred subscribers joining, or three hundred layer switches, would
// otherwise each ask the publisher for a keyframe.
func (r *Router) allowPLI(ssrc webrtc.SSRC) bool {
	const minGap = 200 * time.Millisecond
	r.pliMu.Lock()
	defer r.pliMu.Unlock()
	if r.lastPLI == nil {
		r.lastPLI = map[webrtc.SSRC]time.Time{}
	}
	if last, ok := r.lastPLI[ssrc]; ok && time.Since(last) < minGap {
		return false
	}
	r.lastPLI[ssrc] = time.Now()
	return true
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

func (r *Router) peerState(id string) string {
	r.mu.RLock()
	p := r.peers[id]
	r.mu.RUnlock()
	if p == nil {
		return ""
	}
	return p.ConnectionState()
}

// Stats is a point-in-time count of the forward path. Forwarded counts
// subscriber writes. Dropped counts packets read and not forwarded because
// the publisher does not hold the grant.
func (r *Router) Stats() (peers, tracks, subscriptions int, forwarded, dropped uint64) {
	r.mu.RLock()
	peers = len(r.peers)
	list := make([]*trackState, 0, len(r.tracks))
	for _, ts := range r.tracks {
		list = append(list, ts)
	}
	r.mu.RUnlock()
	tracks = len(list)
	for _, ts := range list {
		ts.mu.RLock()
		subscriptions += len(ts.subs)
		ts.mu.RUnlock()
	}
	return peers, tracks, subscriptions, r.forwarded.Load(), r.dropped.Load()
}

// A legacy publisher may continue sending while interaction is paused.
// Restoring room permission alone must not make that stream audible or visible.
type publication struct {
	peer string
	kind webrtc.RTPCodecType
}

func (r *Router) holdIfPaused(p *peer.Peer, policy MediaPolicy) {
	if policy.InteractionPaused && (policy.HostPID == 0 || policy.HostPID != p.ParticipantID) {
		r.held.Store(publication{p.ID, webrtc.RTPCodecTypeAudio}, struct{}{})
		r.held.Store(publication{p.ID, webrtc.RTPCodecTypeVideo}, struct{}{})
	}
}
func (r *Router) allowed(ts *trackState, policy MediaPolicy) bool {
	if !policy.Allows(ts.kind, ts.publisherPID) {
		return false
	}
	_, held := r.held.Load(publication{ts.publisherID, ts.kind})
	return !held
}

// ResumePublication is serialized with grant changes by the SFU admission
// lock. Only an explicit unmute or start-share from this peer can lift its hold.
func (r *Router) ResumePublication(p *peer.Peer, kind webrtc.RTPCodecType) {
	policy := r.current()
	if !policy.Allows(kind, p.ParticipantID) {
		return
	}
	if _, held := r.held.LoadAndDelete(publication{p.ID, kind}); held {
		r.attachAllowed(policy)
	}
}

// SetPolicy enforces a grant. Subscriptions the new policy does not allow are
// removed before the policy becomes visible to the forward loop, and the new
// holder's subscriptions are added only after that. The gap is silence, not
// two publishers.
func (r *Router) SetPolicy(next MediaPolicy) {
	r.detachDenied(next)
	r.mu.Lock()
	for _, p := range r.peers {
		r.holdIfPaused(p, next)
	}
	next.Set = true
	r.policy.Store(next)
	r.mu.Unlock()
	r.attachAllowed(next)
}

func (r *Router) current() MediaPolicy {
	policy, ok := r.policy.Load().(MediaPolicy)
	if !ok {
		return MediaPolicy{}
	}
	return policy
}

func (r *Router) snapshot() ([]*trackState, map[string]*peer.Peer) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	tracks := make([]*trackState, 0, len(r.tracks))
	for _, ts := range r.tracks {
		tracks = append(tracks, ts)
	}
	peers := make(map[string]*peer.Peer, len(r.peers))
	for id, p := range r.peers {
		peers[id] = p
	}
	return tracks, peers
}

func (r *Router) detachDenied(next MediaPolicy) {
	tracks, peers := r.snapshot()
	for _, ts := range tracks {
		if r.allowed(ts, next) {
			continue
		}
		ts.mu.Lock()
		subs := ts.subs
		ts.subs = make(map[string]*subscription)
		ts.mu.Unlock()
		for id, sub := range subs {
			if p := peers[id]; p != nil {
				if err := p.RemoveTrack(sub.sender); err != nil {
					logger.Debug("Router %s: RemoveTrack on %s failed: %v", r.ID, id, err)
				}
			}
		}
	}
}

func (r *Router) attachAllowed(next MediaPolicy) {
	tracks, peers := r.snapshot()
	for _, ts := range tracks {
		if !r.allowed(ts, next) {
			continue
		}
		for id, p := range peers {
			if id == ts.publisherID || !p.InitialNegotiated() {
				continue
			}
			r.addSubscription(ts, p)
		}
	}
}

// TrackCount returns the number of published sources (for diagnostics).
// Simulcast layers of one source count once.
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

// trackKey groups the simulcast layers of one published source. A browser
// sends every layer of a source under the same MID and msid; TrackRemote
// has no MID accessor, so the msid pair (StreamID + track ID) plus kind is
// the grouping key. Layers of the same key differ only in RID.
func trackKey(publisherID string, remote *webrtc.TrackRemote) string {
	return publisherID + "|" + remote.StreamID() + "|" + remote.ID() + "|" + remote.Kind().String()
}

func trackID(publisherID string, ssrc webrtc.SSRC) string {
	return publisherID + "-" + strconv.FormatUint(uint64(ssrc), 10)
}

// layerRank orders simulcast layers by expected quality. Two RID naming
// conventions are recognized: q/h/f (quarter/half/full, browsers) and
// 0/1/2 (low/mid/high). Unknown or empty RIDs rank lowest so that an
// explicit simulcast layer always wins over an unlabeled one; a
// non-simulcast track has a single "" layer and is unaffected.
func layerRank(rid string) int {
	switch rid {
	case "f", "2":
		return 3
	case "h", "1":
		return 2
	case "q", "0":
		return 1
	default:
		return 1
	}
}

// highestLayerRIDLocked returns the RID of the highest-ranked known layer.
// Callers must hold ts.mu.
func highestLayerRIDLocked(ts *trackState) string {
	best := ""
	bestRank := -1
	for rid := range ts.layers {
		if rank := layerRank(rid); rank > bestRank {
			best, bestRank = rid, rank
		}
	}
	return best
}

func remoteCodec(remote *webrtc.TrackRemote) webrtc.RTPCodecCapability {
	return webrtc.RTPCodecCapability{
		MimeType: remote.Codec().MimeType,
		// H264 (profile-level-id) and VP9 need the fmtp line to decode.
		SDPFmtpLine: remote.Codec().SDPFmtpLine,
	}
}
