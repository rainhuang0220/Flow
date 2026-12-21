// Package sfu wires the signaling protocol (WebSocket + HTTP API) to the
// room manager and the media routers. It implements signaling protocol v1:
// one PeerConnection per client, client offers first, the server
// re-negotiates with server-initiated offers as tracks come and go.
// Protocol v1.1 adds set-layer/layer-changed for simulcast layer selection.
package sfu

import (
	"bytes"
	"context"
	"crypto/subtle"
	_ "embed"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/gorilla/websocket"
	"github.com/pion/webrtc/v4"
	"github.com/txhy/sfu/internal/admission"
	"github.com/txhy/sfu/internal/config"
	"github.com/txhy/sfu/internal/ice"
	"github.com/txhy/sfu/internal/peer"
	"github.com/txhy/sfu/internal/room"
	"github.com/txhy/sfu/internal/router"
	"github.com/txhy/sfu/pkg/logger"
)

//go:embed web/index.html
var demoPage []byte

// Server is the SFU signaling + HTTP server.
type Server struct {
	config        *config.Config
	rooms         *room.Manager
	secret        string
	internalToken string
	allowAny      bool
	origins       map[string]struct{}
	verifier      admission.Verifier
	pcAPI         *webrtc.API
	udpCloser     io.Closer
	networkErr    error

	mu    sync.RWMutex
	peers map[string]*peer.Peer
	conns map[string]*websocket.Conn

	// admitMu guards endedAt, seen, and byPID together with peer registration.
	// Closing a room and admitting a socket take this lock so a ticket that
	// was verified before the room ended cannot create the room afterwards.
	// seen is the highest generation admitted or revoked for a participant.
	// It is not cleared when the live socket goes away.
	admitMu   sync.Mutex
	endedAt   map[string]time.Time
	seen      map[string]map[int64]int64
	grants    map[string]router.MediaPolicy
	byPID     map[string]*livePeer
	notes     map[string]*noteRequest
	noteOwner func(room string, pid, gen int64) bool
	stopSweep chan struct{}
	stopOnce  sync.Once

	// The per-sender rate window and accepted-message log use admitMu so
	// peer replacement cannot interleave with a chat or its receipt.
	history   map[string]*roomHistory
	chatHits  map[string][]time.Time
	chatKept  map[string]chatRecord
	chatOrder map[string][]string

	// beforeAdmit is a test hook. It runs after verify and before admitMu.
	beforeAdmit func()

	upgrader websocket.Upgrader
}

type livePeer struct {
	ink           *inkPage // follows this exact publishing connection
	lastProgress  time.Time
	inkWindow     time.Time
	inkWrites     int
	boardWindow   time.Time
	boardWrites   int
	boardSync     time.Time
	lastNoteCheck time.Time
	id            string
	conn          *websocket.Conn
	peer          *peer.Peer
	room          string
	pid           int64
	gen           int64
}

var errAdmitRejected = errors.New("admission rejected")

// NewServer creates a Server with its own room manager.
// WebSocket joins require a Spring ticket plus a verifier. An empty verifier
// fails closed so a process cannot silently fall back to anonymous rooms.
func NewServer(cfg *config.Config) *Server {
	s := &Server{
		config:        cfg,
		rooms:         room.NewManager(cfg),
		secret:        cfg.Admission.Secret,
		internalToken: cfg.Admission.InternalToken,
		allowAny:      cfg.Admission.AllowAnyOrigin,
		origins:       parseOrigins(cfg.Admission.AllowedOrigins),
		peers:         make(map[string]*peer.Peer),
		conns:         make(map[string]*websocket.Conn),
		endedAt:       map[string]time.Time{},
		seen:          map[string]map[int64]int64{},
		grants:        map[string]router.MediaPolicy{},
		byPID:         map[string]*livePeer{},
		notes:         map[string]*noteRequest{},
		stopSweep:     make(chan struct{}),
		chatHits:      map[string][]time.Time{},
		chatKept:      map[string]chatRecord{},
		chatOrder:     map[string][]string{},
	}
	if err := cfg.NetworkError(); err != nil {
		s.networkErr = err
	} else if api, closer, err := ice.Prepare(&cfg.WebRTC); err != nil {
		s.networkErr = err
	} else {
		s.pcAPI = api
		s.udpCloser = closer
	}
	if cfg.Admission.ControlURL != "" {
		control := &admission.HTTPVerifier{
			BaseURL:       strings.TrimRight(cfg.Admission.ControlURL, "/"),
			InternalToken: cfg.Admission.InternalToken,
		}
		s.verifier = control
		s.noteOwner = control.CanHostNotes
	} else if cfg.Admission.UseMemory {
		s.verifier = admission.NewMemory()
	}
	s.upgrader = websocket.Upgrader{
		CheckOrigin:     s.checkOrigin,
		ReadBufferSize:  1024,
		WriteBufferSize: 1024,
	}
	go s.sweepLoop()
	return s
}

// NetworkError is set when public ICE settings are invalid or the UDP mux
// port cannot be bound. main refuses to listen. Tests leave it nil.
func (s *Server) NetworkError() error {
	if s == nil {
		return nil
	}
	return s.networkErr
}

// SetVerifier replaces the admission verifier. Tests use this to install an
// in-memory room-status check without standing up Spring.
func (s *Server) SetVerifier(v admission.Verifier) {
	s.verifier = v
}

// SetBeforeAdmit installs a test hook that runs after ticket verification and
// before the admit lock. Production leaves it nil.
func (s *Server) SetBeforeAdmit(fn func()) {
	s.beforeAdmit = fn
}

// Handler returns the HTTP routes. /health stays public and aggregate.
// Room listing, room creation, and close are internal. /ws requires a ticket.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/ws", s.handleWebSocket)
	mux.HandleFunc("/health", s.handleHealth)
	mux.HandleFunc("/api/rooms", s.handleRooms)
	mux.HandleFunc("/api/room/create", s.handleCreateRoom)
	mux.HandleFunc("/internal/rooms/", s.handleInternalRoom)
	mux.HandleFunc("/internal/peers/drop", s.handleDropPeer)
	mux.HandleFunc("/", s.handleIndex)
	return mux
}

// GetRoomManager exposes the room manager.
func (s *Server) GetRoomManager() *room.Manager {
	return s.rooms
}

// GetPeerCount returns the number of connected peers.
func (s *Server) GetPeerCount() int {
	s.admitMu.Lock()
	defer s.admitMu.Unlock()
	return len(s.peers)
}

func (s *Server) addPeer(p *peer.Peer, conn *websocket.Conn) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.peers[p.ID] = p
	s.conns[p.ID] = conn
}

func (s *Server) removePeer(id string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.peers, id)
	delete(s.conns, id)
}

// Close tears down every peer and the room manager.
func (s *Server) Close() {
	s.stopOnce.Do(func() { close(s.stopSweep) })
	s.admitMu.Lock()
	peers := make([]*peer.Peer, 0, len(s.peers))
	for _, p := range s.peers {
		peers = append(peers, p)
	}
	s.peers = make(map[string]*peer.Peer)
	s.conns = make(map[string]*websocket.Conn)
	s.byPID = make(map[string]*livePeer)
	s.endedAt = map[string]time.Time{}
	s.seen = map[string]map[int64]int64{}
	s.admitMu.Unlock()

	for _, p := range peers {
		p.Close()
	}
	s.rooms.Close()
	logger.Info("SFU server closed")
}

// --- WebSocket signaling ---

func (s *Server) handleWebSocket(w http.ResponseWriter, r *http.Request) {
	if s.networkErr != nil {
		http.Error(w, `{"error":"media network is not configured"}`, http.StatusServiceUnavailable)
		return
	}
	ticket := r.URL.Query().Get("ticket")
	if ticket == "" {
		http.Error(w, `{"error":"ticket is required"}`, http.StatusUnauthorized)
		return
	}
	claims, err := admission.Parse(s.secret, ticket)
	if err != nil {
		http.Error(w, `{"error":"invalid ticket"}`, http.StatusUnauthorized)
		return
	}
	if s.verifier == nil {
		http.Error(w, `{"error":"admission is not configured"}`, http.StatusServiceUnavailable)
		return
	}
	decision, err := s.verifier.Verify(r.Context(), ticket, claims)
	if err != nil {
		// Signature expiry is not sufficient: the verifier saw room state or replay.
		http.Error(w, `{"error":"admission denied"}`, http.StatusForbidden)
		return
	}
	roomID := claims.Room
	name := claims.Name
	gen := decision.Gen

	conn, err := s.upgrader.Upgrade(w, r, nil)
	if err != nil {
		logger.Error("WebSocket upgrade failed: %v", err)
		s.notifyDisconnected(claims, gen)
		return
	}

	peerID := "peer-" + uuid.NewString()[:8]
	p, err := peer.NewPeer(peerID, roomID, name, &s.config.WebRTC, s.pcAPI)
	if err != nil {
		logger.Error("Failed to create peer: %v", err)
		conn.Close()
		s.notifyDisconnected(claims, gen)
		return
	}
	p.ParticipantID = claims.PID

	if s.beforeAdmit != nil {
		s.beforeAdmit()
	}
	rm, replaced, err := s.admit(roomID, claims.PID, gen, p, conn, decision.Grant)
	for _, old := range replaced {
		_ = old.Close()
	}
	if err != nil {
		logger.Error("Failed to admit %s to room %s: %v", peerID, roomID, err)
		p.Close()
		conn.Close()
		s.notifyDisconnected(claims, gen)
		return
	}
	s.notifyConnected(claims, gen)

	p.OnICECandidate = func(c *webrtc.ICECandidateInit) {
		_ = p.SendJSON("ice-candidate", map[string]any{"candidate": c})
	}
	p.OnTrack = func(track *webrtc.TrackRemote, receiver *webrtc.RTPReceiver) {
		rm.Router.AddTrack(p, track, receiver)
	}
	p.OnConnectionStateChange = func(state webrtc.PeerConnectionState) {
		logger.Info("Peer %s (%s) state: %s", p.ID, p.Name, state.String())
	}

	go s.writePump(conn, p)

	s.readPump(conn, p, rm) // blocks until the socket closes or "leave"

	// Cleanup path (shared by disconnect and explicit leave).
	rm.RemoveParticipant(p.ID)
	s.detach(p.ID, roomID, claims.PID, gen)
	p.Close()
	conn.Close()
	rm.Router.BroadcastExcept("", "peer-left", map[string]any{
		"id":            p.ID,
		"participantId": p.ParticipantID,
	})
	s.notifyDisconnected(claims, gen)
}

func pidKey(room string, pid int64) string {
	return room + ":" + strconv.FormatInt(pid, 10)
}

// admit registers the socket only if the room is not ended and this generation
// is newer than every generation already admitted or revoked. Disconnecting
// the live socket does not lower that floor. The check and the room create
// share admitMu.
func (s *Server) admit(roomID string, pid, gen int64, p *peer.Peer, conn *websocket.Conn, grant *admission.Grant) (*room.Room, []*websocket.Conn, error) {
	s.admitMu.Lock()
	defer s.admitMu.Unlock()
	s.sweepLocked(time.Now())
	if _, dead := s.endedAt[roomID]; dead {
		return nil, nil, errAdmitRejected
	}
	previous := s.generationSeen(roomID, pid)
	if gen <= previous {
		return nil, nil, errAdmitRejected
	}
	key := pidKey(roomID, pid)
	if n := s.notes[roomID]; n != nil && !n.recording {
		s.endNotesLocked(roomID, "cancelled")
	}
	var replaced []*websocket.Conn
	if old, ok := s.byPID[key]; ok {
		s.removeNotesPeerLocked(roomID, old.peer)
		delete(s.byPID, key)
		delete(s.peers, old.id)
		delete(s.conns, old.id)
		if prev, err := s.rooms.GetRoom(roomID); err == nil {
			prev.RemoveParticipant(old.id)
		}
		replaced = append(replaced, old.conn)
	}
	s.raiseSeen(roomID, pid, gen)
	rm, err := s.rooms.GetOrCreateRoom(roomID, roomID)
	if err != nil {
		return nil, replaced, err
	}
	if err := rm.AddParticipant(p); err != nil {
		return nil, replaced, err
	}
	missed := s.resumeRoomLocked(p, time.Now(), previous > 0)
	s.peers[p.ID] = p
	s.conns[p.ID] = conn
	s.byPID[key] = &livePeer{id: p.ID, conn: conn, peer: p, room: roomID, pid: pid, gen: gen}
	if grant != nil {
		s.mergeGrantLocked(roomID, *grant)
	}
	if policy, ok := s.grants[roomID]; ok {
		rm.Router.SetPolicy(policy)
	}
	if conn != nil {
		// Queue the capability frame before other peers can send chat to this
		// connection. A new client can then acknowledge its first delivery.
		_ = p.SendJSON("joined", map[string]any{
			"peer_id":      p.ID,
			"room_id":      roomID,
			"participants": participantList(rm),
			"chat":         chatVersion,
			"quality":      1,
			"catchup":      missed,
			"board":        1,
			"boardCount":   len(rm.Board.Items),
			"ink":          1,
		})
		s.syncInkLocked(p)
		rm.Router.BroadcastExcept(p.ID, "peer-joined", map[string]any{
			"id":            p.ID,
			"name":          p.Name,
			"participantId": p.ParticipantID,
		})
	}
	s.addNotesPeerLocked(roomID, p)
	return rm, replaced, nil
}

// mergeGrantLocked keeps the newer snapshot. admitMu is held.
func (s *Server) mergeGrantLocked(roomID string, grant admission.Grant) {
	next := router.MediaPolicy{
		HostPID: grant.HostPID, InteractionPaused: grant.InteractionPaused,
		Hosted:    grant.Hosted,
		AudioPID:  grant.AudioPID,
		AudioGen:  grant.AudioGen,
		ScreenPID: grant.ScreenPID,
		ScreenGen: grant.ScreenGen,
	}
	accepted, stale, changed := router.Accept(s.grants[roomID], next)
	if stale || !changed {
		return
	}
	s.grants[roomID] = accepted
	s.revokeInkLocked(roomID)
}

func (s *Server) generationSeen(roomID string, pid int64) int64 {
	floor, ok := s.seen[roomID]
	if !ok {
		return 0
	}
	return floor[pid]
}

func (s *Server) raiseSeen(roomID string, pid, gen int64) {
	floor := s.seen[roomID]
	if floor == nil {
		floor = map[int64]int64{}
		s.seen[roomID] = floor
	}
	if gen > floor[pid] {
		floor[pid] = gen
	}
}

// tombstoneGrace keeps a closed room rejected for longer than a ticket lives,
// then drops the room's generation floor so the maps do not grow without bound.
const tombstoneGrace = 15 * time.Minute

func (s *Server) sweepLocked(now time.Time) {
	for _, h := range s.history {
		h.trim(now)
	}
	for room, n := range s.notes {
		if n.recording && !n.valid(now) {
			s.endNotesLocked(room, "cancelled")
		}
	}
	for room, at := range s.endedAt {
		if now.Sub(at) > tombstoneGrace {
			delete(s.endedAt, room)
			delete(s.seen, room)
			delete(s.grants, room)
		}
	}
}

func (s *Server) sweepLoop() {
	ticker := time.NewTicker(time.Minute)
	defer ticker.Stop()
	for {
		select {
		case <-s.stopSweep:
			return
		case now := <-ticker.C:
			s.admitMu.Lock()
			s.sweepLocked(now)
			s.admitMu.Unlock()
		}
	}
}

func (s *Server) detach(id, roomID string, pid, gen int64) {
	s.admitMu.Lock()
	defer s.admitMu.Unlock()
	delete(s.peers, id)
	delete(s.conns, id)
	key := pidKey(roomID, pid)
	if cur, ok := s.byPID[key]; ok && cur.id == id && cur.gen == gen {
		if h := s.history[roomID]; h != nil {
			h.depart(pid, time.Now())
		}
		s.removeNotesPeerLocked(roomID, cur.peer)
		delete(s.byPID, key)
	}
}

func participantList(rm *room.Room) []map[string]any {
	list := make([]map[string]any, 0)
	for _, part := range rm.GetParticipants() {
		item := map[string]any{"id": part.ID, "name": part.Name}
		if part.ParticipantID > 0 {
			item["participantId"] = part.ParticipantID
		}
		list = append(list, item)
	}
	return list
}

func (s *Server) readPump(conn *websocket.Conn, p *peer.Peer, rm *room.Room) {
	for {
		_, raw, err := conn.ReadMessage()
		if err != nil {
			if websocket.IsUnexpectedCloseError(err, websocket.CloseGoingAway, websocket.CloseAbnormalClosure) {
				logger.Warn("Peer %s WebSocket error: %v", p.ID, err)
			}
			return
		}

		var msg peer.Message
		if err := json.Unmarshal(raw, &msg); err != nil {
			p.SendError("invalid message format")
			continue
		}

		switch msg.Type {
		case "audio-progress":
			s.audioProgress(p, rm)
		case "offer":
			s.handleOffer(p, rm, msg.Data)
		case "answer":
			s.handleAnswer(p, msg.Data)
		case "ice-candidate":
			s.handleICECandidate(p, msg.Data)
		case "broadcast":
			s.handleBroadcast(p, rm, msg.Data)
		case "note-caption":
			s.handleCaption(p, msg.Data)
		case "note-consent":
			s.handleNotes(p, msg.Data)
		case "board":
			s.handleBoard(p, rm, msg.Data)
		case "chat":
			s.handleChat(p, msg.Data)
		case "chat-ack":
			s.handleChatAck(p, msg.Data)
		case "set-layer":
			s.handleSetLayer(p, rm, msg.Data)
		case "leave":
			return
		default:
			p.SendError("unknown message type: " + msg.Type)
		}
	}
}

func (s *Server) writePump(conn *websocket.Conn, p *peer.Peer) {
	for data := range p.SendChan() {
		if err := conn.WriteMessage(websocket.TextMessage, data); err != nil {
			return
		}
	}
}

func (s *Server) handleOffer(p *peer.Peer, rm *room.Room, data json.RawMessage) {
	var body struct {
		SDP webrtc.SessionDescription `json:"sdp"`
	}
	if err := json.Unmarshal(data, &body); err != nil || body.SDP.SDP == "" {
		p.SendError("invalid offer")
		return
	}

	answer, err := p.ProcessOffer(&body.SDP)
	if err != nil {
		logger.Error("Peer %s: ProcessOffer failed: %v", p.ID, err)
		p.SendError("failed to process offer: " + err.Error())
		return
	}

	if err := p.SendJSON("answer", map[string]any{"sdp": answer}); err != nil {
		logger.Warn("Peer %s: failed to send answer: %v", p.ID, err)
		return
	}

	// Initial negotiation done: subscribe the peer to all tracks that
	// already exist in the room. AddTrack fires negotiationneeded, so the
	// server follows up with its own offer carrying the new m-lines.
	rm.Router.SubscribePeer(p)
}

func (s *Server) handleAnswer(p *peer.Peer, data json.RawMessage) {
	var body struct {
		SDP webrtc.SessionDescription `json:"sdp"`
	}
	if err := json.Unmarshal(data, &body); err != nil || body.SDP.SDP == "" {
		p.SendError("invalid answer")
		return
	}

	if err := p.ProcessAnswer(&body.SDP); err != nil {
		logger.Error("Peer %s: ProcessAnswer failed: %v", p.ID, err)
		p.SendError("failed to process answer: " + err.Error())
	}
}

func (s *Server) handleICECandidate(p *peer.Peer, data json.RawMessage) {
	var body struct {
		Candidate webrtc.ICECandidateInit `json:"candidate"`
	}
	if err := json.Unmarshal(data, &body); err != nil {
		p.SendError("invalid ice-candidate")
		return
	}

	if err := p.AddICECandidate(body.Candidate); err != nil {
		logger.Debug("Peer %s: AddICECandidate failed: %v", p.ID, err)
	}
}

func (s *Server) handleBroadcast(p *peer.Peer, rm *room.Room, data json.RawMessage) {
	var tag struct {
		Type string `json:"type"`
	}
	if json.Unmarshal(data, &tag) == nil && (strings.HasPrefix(tag.Type, "screen-share-") || strings.HasPrefix(tag.Type, "anno-")) {
		s.handleInk(p, rm, data)
		return
	}
	canonical, err := canonicalMemberBroadcast(data)
	if err != nil {
		p.SendError("broadcast type is not allowed")
		return
	}
	if tag.Type == "unmute" {
		s.admitMu.Lock()
		defer s.admitMu.Unlock()
		live := s.byPID[pidKey(rm.ID, p.ParticipantID)]
		if live == nil || live.peer != p || !s.interactionAllowedLocked(p) {
			return
		}
		rm.Router.ResumePublication(p, webrtc.RTPCodecTypeAudio)
	}
	if tag.Type == "chat" {
		s.admitMu.Lock()
		defer s.admitMu.Unlock()
		if !s.interactionAllowedLocked(p) {
			p.SendError("chat paused")
			return
		}
		// Legacy chat does not carry a stable message id for replay.
		if h := s.history[p.RoomID]; h != nil {
			for pid, a := range h.away {
				a.lost = true
				h.away[pid] = a
			}
		}
	}
	out, err := json.Marshal(peer.Message{Type: "broadcast", From: p.ID, Data: canonical})
	if err != nil {
		return
	}
	for _, other := range rm.Router.Peers() {
		if other.ID == p.ID {
			continue
		}
		_ = other.SendRaw(out)
	}
}

// handleSetLayer implements signaling v1.1: the subscriber picks which
// simulcast layer of a publisher's track it wants to receive. On success
// the server confirms with a layer-changed receipt; unknown publishers and
// layers get an error message instead.
func (s *Server) handleSetLayer(p *peer.Peer, rm *room.Room, data json.RawMessage) {
	var body struct {
		Publisher string `json:"publisher"`
		Layer     string `json:"layer"`
	}
	if err := json.Unmarshal(data, &body); err != nil || body.Publisher == "" || body.Layer == "" {
		p.SendError("invalid set-layer")
		return
	}

	if err := rm.Router.SetLayer(p.ID, body.Publisher, body.Layer); err != nil {
		p.SendError(err.Error())
		return
	}

	if err := p.SendJSON("layer-changed", map[string]string{
		"publisher": body.Publisher,
		"layer":     body.Layer,
	}); err != nil {
		logger.Warn("Peer %s: failed to send layer-changed: %v", p.ID, err)
	}
}

// --- HTTP API ---

func (s *Server) handleIndex(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != "/" {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	_, _ = w.Write(demoPage)
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"status":    "ok",
		"service":   "flow-sfu",
		"rooms":     len(s.rooms.ListRooms()),
		"peers":     s.GetPeerCount(),
		"max_peers": s.config.WebRTC.MaxParticipants,
	})
}

func (s *Server) handleRooms(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if !s.allowInternal(w, r) {
		return
	}

	rooms := s.rooms.ListRooms()
	roomList := make([]map[string]interface{}, 0, len(rooms))
	for _, rm := range rooms {
		roomList = append(roomList, map[string]interface{}{
			"id":           rm.ID,
			"name":         rm.Name,
			"participants": rm.GetParticipantCount(),
			"created_at":   rm.CreatedAt().Format(time.RFC3339),
		})
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"rooms": roomList,
	})
}

func (s *Server) handleCreateRoom(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if !s.allowInternal(w, r) {
		return
	}

	var data struct {
		Name string `json:"name"`
	}
	if err := json.NewDecoder(r.Body).Decode(&data); err != nil {
		http.Error(w, "Invalid request", http.StatusBadRequest)
		return
	}

	rm, err := s.rooms.CreateRoom(data.Name)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"room_id": rm.ID,
		"name":    rm.Name,
	})
}

func (s *Server) handleInternalRoom(w http.ResponseWriter, r *http.Request) {
	if !s.allowInternal(w, r) {
		return
	}
	path := strings.Trim(strings.TrimPrefix(r.URL.Path, "/internal/rooms/"), "/")
	if strings.HasSuffix(path, "/close") && r.Method == http.MethodPost {
		s.closeRoomHTTP(w, strings.Trim(strings.TrimSuffix(path, "/close"), "/"))
		return
	}
	if strings.HasSuffix(path, "/grant") && r.Method == http.MethodPost {
		s.grantHTTP(w, r, strings.Trim(strings.TrimSuffix(path, "/grant"), "/"))
		return
	}
	if strings.HasSuffix(path, "/trace") {
		s.traceHTTP(w, r, strings.Trim(strings.TrimSuffix(path, "/trace"), "/"))
		return
	}
	if r.Method == http.MethodGet && path != "" && !strings.Contains(path, "/") {
		s.describeRoom(w, path)
		return
	}
	http.NotFound(w, r)
}

func (s *Server) describeRoom(w http.ResponseWriter, roomID string) {
	w.Header().Set("Content-Type", "application/json")
	rm, err := s.rooms.GetRoom(roomID)
	if err != nil {
		w.WriteHeader(http.StatusNotFound)
		_ = json.NewEncoder(w).Encode(map[string]any{"peers": 0, "present": false})
		return
	}
	_, tracks, subscriptions, forwarded, dropped := rm.Router.Stats()
	_ = json.NewEncoder(w).Encode(map[string]any{
		"id":            rm.ID,
		"peers":         rm.GetParticipantCount(),
		"present":       true,
		"published":     tracks,
		"subscriptions": subscriptions,
		"forwarded":     forwarded,
		"dropped":       dropped,
	})
}

func (s *Server) traceHTTP(w http.ResponseWriter, r *http.Request, roomID string) {
	w.Header().Set("Content-Type", "application/json")
	rm, err := s.rooms.GetRoom(roomID)
	if err != nil || rm == nil || rm.Router == nil {
		w.WriteHeader(http.StatusNotFound)
		_ = json.NewEncoder(w).Encode(map[string]any{"present": false})
		return
	}
	switch r.Method {
	case http.MethodPost:
		seconds := 30
		var body struct {
			Seconds int `json:"seconds"`
		}
		if r.Body != nil {
			_ = json.NewDecoder(io.LimitReader(r.Body, 256)).Decode(&body)
		}
		if body.Seconds > 0 {
			seconds = body.Seconds
		}
		until := rm.Router.EnableTrace(seconds)
		_ = json.NewEncoder(w).Encode(map[string]any{"id": roomID, "until": until, "seconds": seconds})
	case http.MethodGet:
		_ = json.NewEncoder(w).Encode(rm.Router.Trace())
	default:
		w.WriteHeader(http.StatusMethodNotAllowed)
	}
}

func (s *Server) closeRoomHTTP(w http.ResponseWriter, roomID string) {
	s.admitMu.Lock()
	s.endNotesLocked(roomID, "cancelled")
	s.endedAt[roomID] = time.Now()
	delete(s.grants, roomID)
	delete(s.history, roomID)
	s.sweepLocked(time.Now())
	if mem, ok := s.verifier.(*admission.Memory); ok {
		mem.End(roomID)
	}
	var conns []*websocket.Conn
	var peers []*peer.Peer
	for key, live := range s.byPID {
		if live.room != roomID {
			continue
		}
		conns = append(conns, live.conn)
		if live.peer != nil {
			peers = append(peers, live.peer)
		}
		delete(s.byPID, key)
		delete(s.peers, live.id)
		delete(s.conns, live.id)
	}
	s.admitMu.Unlock()

	w.Header().Set("Content-Type", "application/json")
	rm, err := s.rooms.GetRoom(roomID)
	present := err == nil
	if present {
		rm.Router.BroadcastExcept("", "broadcast", serverMeetingEnded())
		time.Sleep(120 * time.Millisecond)
	}
	for _, p := range peers {
		p.Close()
	}
	for _, c := range conns {
		_ = c.Close()
	}
	_ = s.rooms.CloseRoom(roomID)
	_ = json.NewEncoder(w).Encode(map[string]any{"closed": true, "present": present, "peers": 0})
}

func (s *Server) grantHTTP(w http.ResponseWriter, r *http.Request, roomID string) {
	var body struct {
		Mode                string `json:"mode"`
		FloorParticipantID  *int64 `json:"floorParticipantId"`
		FloorGen            int64  `json:"floorGen"`
		ScreenParticipantID *int64 `json:"screenParticipantId"`
		HostPID             *int64 `json:"hostParticipantId"`
		InteractionPaused   bool   `json:"interactionPaused"`
		ScreenGen           int64  `json:"screenGen"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || (body.Mode != "open" && body.Mode != "hosted") || body.FloorGen < 0 || body.ScreenGen < 0 {
		http.Error(w, "invalid request", http.StatusBadRequest)
		return
	}
	next := router.MediaPolicy{
		HostPID: nonNegative(body.HostPID), InteractionPaused: body.InteractionPaused,
		Hosted:    body.Mode == "hosted",
		AudioPID:  nonNegative(body.FloorParticipantID),
		AudioGen:  body.FloorGen,
		ScreenPID: nonNegative(body.ScreenParticipantID),
		ScreenGen: body.ScreenGen,
	}

	s.admitMu.Lock()
	if _, dead := s.endedAt[roomID]; dead {
		s.admitMu.Unlock()
		writeGrant(w, true, false, false)
		return
	}
	accepted, stale, changed := router.Accept(s.grants[roomID], next)
	if !stale && changed {
		if n := s.notes[roomID]; n != nil && !n.recording && accepted.Hosted != s.grants[roomID].Hosted {
			s.endNotesLocked(roomID, "cancelled")
		}
		s.grants[roomID] = accepted
		s.revokeInkLocked(roomID)
	}
	policy := s.grants[roomID]
	if stale {
		s.admitMu.Unlock()
		writeGrant(w, false, true, false)
		return
	}
	rm, err := s.rooms.GetRoom(roomID)
	present := err == nil
	if present {
		if changed {
			rm.Router.SetPolicy(policy)
		}
		rm.Router.BroadcastExcept("", "broadcast", floorBroadcast(policy))
	}
	s.admitMu.Unlock()
	writeGrant(w, true, false, present)
}

func floorBroadcast(policy router.MediaPolicy) controlFloorState {
	mode := "open"
	if policy.Hosted {
		mode = "hosted"
	}
	return controlFloorState{
		Type:                "floor-state",
		Source:              "sfu",
		Mode:                mode,
		FloorParticipantID:  positive(policy.AudioPID),
		FloorGen:            policy.AudioGen,
		ScreenParticipantID: positive(policy.ScreenPID),
		ScreenGen:           policy.ScreenGen,
	}
}

func positive(pid int64) *int64 {
	if pid <= 0 {
		return nil
	}
	return &pid
}

func nonNegative(pid *int64) int64 {
	if pid == nil || *pid < 0 {
		return 0
	}
	return *pid
}

func writeGrant(w http.ResponseWriter, applied, stale, present bool) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{
		"applied": applied,
		"stale":   stale,
		"present": present,
	})
}

func (s *Server) handleDropPeer(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if !s.allowInternal(w, r) {
		return
	}
	var body struct {
		Room string `json:"room"`
		PID  int64  `json:"pid"`
		Gen  int64  `json:"gen"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.Room == "" || body.PID <= 0 || body.Gen <= 0 {
		http.Error(w, "invalid request", http.StatusBadRequest)
		return
	}
	conns, peers, ids := s.revokeParticipant(body.Room, body.PID, body.Gen)
	if rm, err := s.rooms.GetRoom(body.Room); err == nil {
		for _, id := range ids {
			rm.RemoveParticipant(id)
		}
	}
	for _, p := range peers {
		p.Close()
	}
	for _, c := range conns {
		_ = c.Close()
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"dropped": len(ids)})
}

func (s *Server) revokeParticipant(roomID string, pid, gen int64) ([]*websocket.Conn, []*peer.Peer, []string) {
	s.admitMu.Lock()
	defer s.admitMu.Unlock()
	// A revoke can arrive after detach. A stale generation must not
	// erase a later connection's replay marker.
	if h := s.history[roomID]; h != nil && gen >= s.generationSeen(roomID, pid) {
		h.forget(pid)
	}
	s.raiseSeen(roomID, pid, gen)
	key := pidKey(roomID, pid)
	live, ok := s.byPID[key]
	if !ok || live.gen > gen {
		return nil, nil, nil
	}
	s.removeNotesPeerLocked(roomID, live.peer)
	delete(s.byPID, key)
	delete(s.peers, live.id)
	delete(s.conns, live.id)
	var peers []*peer.Peer
	if live.peer != nil {
		peers = []*peer.Peer{live.peer}
	}
	return []*websocket.Conn{live.conn}, peers, []string{live.id}
}

func (s *Server) notifyConnected(c admission.Claims, gen int64) {
	s.postControl("/internal/sfu/peers/connected", c, gen)
}

func (s *Server) notifyDisconnected(c admission.Claims, gen int64) {
	s.postControl("/internal/sfu/peers/disconnected", c, gen)
}

func (s *Server) postControl(path string, c admission.Claims, gen int64) {
	httpV, ok := s.verifier.(*admission.HTTPVerifier)
	if !ok || httpV.BaseURL == "" || httpV.InternalToken == "" || gen <= 0 {
		return
	}
	go func() {
		body, _ := json.Marshal(map[string]any{"pid": c.PID, "room": c.Room, "gen": gen})
		for attempt := 0; attempt < 3; attempt++ {
			ctx, cancel := context.WithTimeout(context.Background(), 800*time.Millisecond)
			req, err := http.NewRequestWithContext(ctx, http.MethodPost, httpV.BaseURL+path, bytes.NewReader(body))
			if err != nil {
				cancel()
				return
			}
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("X-Flow-Internal", httpV.InternalToken)
			client := httpV.Client
			if client == nil {
				client = &http.Client{Timeout: 800 * time.Millisecond}
			}
			res, err := client.Do(req)
			if err == nil {
				res.Body.Close()
				if res.StatusCode >= 200 && res.StatusCode < 300 {
					cancel()
					return
				}
			}
			cancel()
			time.Sleep(time.Duration(attempt+1) * 100 * time.Millisecond)
		}
		logger.Warn("control notify %s failed for room %s", path, c.Room)
	}()
}

func (s *Server) allowInternal(w http.ResponseWriter, r *http.Request) bool {
	if s.internalToken == "" {
		http.Error(w, "internal token is not configured", http.StatusServiceUnavailable)
		return false
	}
	got := r.Header.Get("X-Flow-Internal")
	if subtle.ConstantTimeCompare([]byte(got), []byte(s.internalToken)) != 1 {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return false
	}
	return true
}

func (s *Server) checkOrigin(r *http.Request) bool {
	if s.allowAny {
		return true
	}
	origin := r.Header.Get("Origin")
	if origin == "" {
		return true
	}
	u, err := url.Parse(origin)
	if err != nil {
		return false
	}
	host := u.Hostname()
	if host == "localhost" || host == "127.0.0.1" || host == "::1" {
		return true
	}
	_, ok := s.origins[origin]
	return ok
}

func parseOrigins(raw string) map[string]struct{} {
	out := map[string]struct{}{}
	for _, part := range strings.Split(raw, ",") {
		part = strings.TrimSpace(part)
		if part != "" {
			out[part] = struct{}{}
		}
	}
	return out
}
