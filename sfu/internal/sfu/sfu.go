// Package sfu wires the signaling protocol (WebSocket + HTTP API) to the
// room manager and the media routers. It implements signaling protocol v1:
// one PeerConnection per client, client offers first, the server
// re-negotiates with server-initiated offers as tracks come and go.
// Protocol v1.1 adds set-layer/layer-changed for simulcast layer selection.
package sfu

import (
	_ "embed"
	"encoding/json"
	"net/http"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/gorilla/websocket"
	"github.com/pion/webrtc/v4"
	"github.com/txhy/sfu/internal/config"
	"github.com/txhy/sfu/internal/peer"
	"github.com/txhy/sfu/internal/room"
	"github.com/txhy/sfu/pkg/logger"
)

//go:embed web/index.html
var demoPage []byte

// Server is the SFU signaling + HTTP server.
type Server struct {
	config *config.Config
	rooms  *room.Manager

	mu    sync.RWMutex
	peers map[string]*peer.Peer

	upgrader websocket.Upgrader
}

// NewServer creates a Server with its own room manager.
func NewServer(cfg *config.Config) *Server {
	return &Server{
		config: cfg,
		rooms:  room.NewManager(cfg),
		peers:  make(map[string]*peer.Peer),
		upgrader: websocket.Upgrader{
			CheckOrigin:     func(r *http.Request) bool { return true },
			ReadBufferSize:  1024,
			WriteBufferSize: 1024,
		},
	}
}

// Handler returns the HTTP routes: /ws, /health, /api/rooms,
// /api/room/create and the demo page at /.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/ws", s.handleWebSocket)
	mux.HandleFunc("/health", s.handleHealth)
	mux.HandleFunc("/api/rooms", s.handleRooms)
	mux.HandleFunc("/api/room/create", s.handleCreateRoom)
	mux.HandleFunc("/", s.handleIndex)
	return mux
}

// GetRoomManager exposes the room manager.
func (s *Server) GetRoomManager() *room.Manager {
	return s.rooms
}

// GetPeerCount returns the number of connected peers.
func (s *Server) GetPeerCount() int {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return len(s.peers)
}

func (s *Server) addPeer(p *peer.Peer) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.peers[p.ID] = p
}

func (s *Server) removePeer(id string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.peers, id)
}

// Close tears down every peer and the room manager.
func (s *Server) Close() {
	s.mu.Lock()
	peers := make([]*peer.Peer, 0, len(s.peers))
	for _, p := range s.peers {
		peers = append(peers, p)
	}
	s.peers = make(map[string]*peer.Peer)
	s.mu.Unlock()

	for _, p := range peers {
		p.Close()
	}
	s.rooms.Close()
	logger.Info("SFU server closed")
}

// --- WebSocket signaling ---

func (s *Server) handleWebSocket(w http.ResponseWriter, r *http.Request) {
	roomID := r.URL.Query().Get("room")
	name := r.URL.Query().Get("name")
	if roomID == "" || name == "" {
		http.Error(w, `{"error":"room and name query parameters are required"}`, http.StatusBadRequest)
		return
	}

	conn, err := s.upgrader.Upgrade(w, r, nil)
	if err != nil {
		logger.Error("WebSocket upgrade failed: %v", err)
		return
	}

	peerID := "peer-" + uuid.NewString()[:8]
	p, err := peer.NewPeer(peerID, roomID, name, &s.config.WebRTC)
	if err != nil {
		logger.Error("Failed to create peer: %v", err)
		conn.Close()
		return
	}

	rm, err := s.rooms.GetOrCreateRoom(roomID, roomID)
	if err != nil {
		logger.Error("Failed to get/create room %s: %v", roomID, err)
		p.Close()
		conn.Close()
		return
	}

	if err := rm.AddParticipant(p); err != nil {
		logger.Error("Failed to add %s to room %s: %v", peerID, roomID, err)
		p.Close()
		conn.Close()
		return
	}
	s.addPeer(p)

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

	// Notify everyone else, then welcome the new peer with the roster.
	rm.Router.BroadcastExcept(p.ID, "peer-joined", map[string]string{
		"id":   p.ID,
		"name": p.Name,
	})
	_ = p.SendJSON("joined", map[string]any{
		"peer_id":      p.ID,
		"room_id":      roomID,
		"participants": participantList(rm),
	})

	s.readPump(conn, p, rm) // blocks until the socket closes or "leave"

	// Cleanup path (shared by disconnect and explicit leave).
	rm.RemoveParticipant(p.ID)
	s.removePeer(p.ID)
	p.Close()
	conn.Close()
	rm.Router.BroadcastExcept("", "peer-left", map[string]string{"id": p.ID})
}

func participantList(rm *room.Room) []map[string]string {
	list := make([]map[string]string, 0)
	for _, part := range rm.GetParticipants() {
		list = append(list, map[string]string{"id": part.ID, "name": part.Name})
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
		case "offer":
			s.handleOffer(p, rm, msg.Data)
		case "answer":
			s.handleAnswer(p, msg.Data)
		case "ice-candidate":
			s.handleICECandidate(p, msg.Data)
		case "broadcast":
			s.handleBroadcast(p, rm, msg.Data)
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
	out, err := json.Marshal(peer.Message{Type: "broadcast", From: p.ID, Data: data})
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
