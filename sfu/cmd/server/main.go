package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"net/http"
	"time"

	"github.com/gorilla/websocket"
	"github.com/pion/webrtc/v3"
	"github.com/txhy/sfu/internal/config"
	"github.com/txhy/sfu/internal/peer"
	"github.com/txhy/sfu/internal/router"
	"github.com/txhy/sfu/internal/room"
	"github.com/txhy/sfu/internal/sfu"
	"github.com/txhy/sfu/pkg/logger"
)

var (
	upgrader = websocket.Upgrader{
		CheckOrigin: func(r *http.Request) bool {
			return true
		},
		ReadBufferSize:  1024,
		WriteBufferSize: 1024,
	}

	sfuInstance *sfu.SFU
	config_    *config.Config
)

type Message struct {
	Type string          `json:"type"`
	From string          `json:"from,omitempty"`
	To   string          `json:"to,omitempty"`
	Data json.RawMessage `json:"data,omitempty"`
}

func main() {
	port := flag.String("port", "7000", "SFU server port")
	configPath := flag.String("config", "", "Config file path")
	flag.Parse()

	config_ = config.DefaultConfig()
	if *configPath != "" {
		// Load from file if needed
	}

	config_.Server.Port = *port

	logger.Info("Starting TXHY SFU Server...")
	logger.Info("Port: %s", *port)
	logger.Info("Max participants per room: %d", config_.WebRTC.MaxParticipants)

	sfuInstance = sfu.New(config_)

	mux := http.NewServeMux()
	mux.HandleFunc("/ws", handleWebSocket)
	mux.HandleFunc("/health", handleHealth)
	mux.HandleFunc("/api/rooms", handleRooms)
	mux.HandleFunc("/api/room/create", handleCreateRoom)

	server := &http.Server{
		Addr:         ":" + *port,
		Handler:      mux,
		ReadTimeout:  time.Duration(config_.Server.ReadTimeout) * time.Second,
		WriteTimeout: time.Duration(config_.Server.WriteTimeout) * time.Second,
	}

	logger.Info("SFU Server listening on :%s", *port)
	if err := server.ListenAndServe(); err != nil {
		logger.Error("Server error: %v", err)
	}
}

func handleWebSocket(w http.ResponseWriter, r *http.Request) {
	roomID := r.URL.Query().Get("room")
	name := r.URL.Query().Get("name")
	if roomID == "" || name == "" {
		http.Error(w, "room and name are required", http.StatusBadRequest)
		return
	}

	conn, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		logger.Error("WebSocket upgrade failed: %v", err)
		return
	}

	peerID := fmt.Sprintf("peer-%d", time.Now().UnixNano())
	p, err := peer.NewPeer(peerID, roomID, name, &config_.WebRTC)
	if err != nil {
		logger.Error("Failed to create peer: %v", err)
		conn.Close()
		return
	}

	sfuInstance.AddPeer(peerID, p)

	room_, err := sfuInstance.GetRoomManager().GetOrCreateRoom(roomID, roomID)
	if err != nil {
		logger.Error("Failed to get/create room: %v", err)
		conn.Close()
		sfuInstance.RemovePeer(peerID)
		return
	}

	if err := room_.AddParticipant(p); err != nil {
		logger.Error("Failed to add participant: %v", err)
		conn.Close()
		sfuInstance.RemovePeer(peerID)
		return
	}

	p.OnMessage = func(from string, data []byte) {
		handlePeerMessage(room_, p, data)
	}

	p.OnTrack = func(track *webrtc.TrackRemote, r *router.Router) {
		handleTrack(room_, p, track, r)
	}

	go writePump(conn, p)
	go readPump(conn, p, room_)

	p.SendMessage("joined", map[string]interface{}{
		"peer_id":       peerID,
		"room_id":       roomID,
		"participants": room_.GetParticipants(),
	})
}

func readPump(conn *websocket.Conn, p *peer.Peer, room_ *room.Room) {
	defer func() {
		room_.RemoveParticipant(p.ID)
		sfuInstance.RemovePeer(p.ID)
		conn.Close()
	}()

	for {
		_, message, err := conn.ReadMessage()
		if err != nil {
			if websocket.IsUnexpectedCloseError(err, websocket.CloseGoingAway, websocket.CloseAbnormalClosure) {
				logger.Debug("WebSocket error: %v", err)
			}
			break
		}

		var msg Message
		if err := json.Unmarshal(message, &msg); err != nil {
			logger.Error("Failed to parse message: %v", err)
			continue
		}

		handleMessage(room_, p, &msg)
	}
}

func writePump(conn *websocket.Conn, p *peer.Peer) {
	for {
		select {
		case data, ok := <-p.sendCh:
			if !ok {
				conn.Close()
				return
			}
			if err := conn.WriteMessage(websocket.TextMessage, data); err != nil {
				return
			}
		}
	}
}

func handleMessage(room_ *room.Room, p *peer.Peer, msg *Message) {
	switch msg.Type {
	case "offer":
		handleOffer(room_, p, msg)
	case "answer":
		handleAnswer(room_, p, msg)
	case "ice-candidate":
		handleIceCandidate(p, msg)
	case "subscribe":
		handleSubscribe(p, msg)
	case "unsubscribe":
		handleUnsubscribe(p, msg)
	case "broadcast":
		handleBroadcast(room_, p, msg)
	case "leave":
		room_.RemoveParticipant(p.ID)
	}
}

func handleOffer(room_ *room.Room, p *peer.Peer, msg *Message) {
	var data struct {
		To   string `json:"to"`
		SDP  webrtc.SessionDescription `json:"sdp"`
	}
	if err := json.Unmarshal(msg.Data, &data); err != nil {
		logger.Error("Failed to parse offer: %v", err)
		return
	}

	targetPeer := sfuInstance.GetPeer(data.To)
	if targetPeer == nil {
		logger.Warn("Target peer not found: %s", data.To)
		return
	}

	answer, err := targetPeer.ProcessOffer(&data.SDP)
	if err != nil {
		logger.Error("Failed to process offer: %v", err)
		return
	}

	targetPeer.SendMessage("offer", map[string]interface{}{
		"from": p.ID,
		"from_name": p.Name,
		"sdp":  answer,
	})
}

func handleAnswer(room_ *room.Room, p *peer.Peer, msg *Message) {
	var data struct {
		To  string `json:"to"`
		SDP webrtc.SessionDescription `json:"sdp"`
	}
	if err := json.Unmarshal(msg.Data, &data); err != nil {
		logger.Error("Failed to parse answer: %v", err)
		return
	}

	targetPeer := sfuInstance.GetPeer(data.To)
	if targetPeer == nil {
		logger.Warn("Target peer not found: %s", data.To)
		return
	}

	if err := targetPeer.ProcessAnswer(&data.SDP); err != nil {
		logger.Error("Failed to process answer: %v", err)
	}
}

func handleIceCandidate(p *peer.Peer, msg *Message) {
	var data struct {
		To        string `json:"to"`
		Candidate webrtc.ICECandidate `json:"candidate"`
	}
	if err := json.Unmarshal(msg.Data, &data); err != nil {
		logger.Error("Failed to parse ice candidate: %v", err)
		return
	}

	targetPeer := sfuInstance.GetPeer(data.To)
	if targetPeer == nil {
		return
	}

	if err := targetPeer.AddIceCandidate(&data.Candidate); err != nil {
		logger.Error("Failed to add ice candidate: %v", err)
	}
}

func handleSubscribe(p *peer.Peer, msg *Message) {
}

func handleUnsubscribe(p *peer.Peer, msg *Message) {
}

func handleBroadcast(room_ *room.Room, p *peer.Peer, msg *Message) {
	var data map[string]interface{}
	if err := json.Unmarshal(msg.Data, &data); err != nil {
		return
	}
	room_.Router.Broadcast(p.ID, "broadcast", data)
}

func handleTrack(room_ *room.Room, p *peer.Peer, track *webrtc.TrackRemote, r *router.Router) {
	logger.Debug("Track received from %s: %s (ssrc: %d)", p.ID, track.Kind(), track.SSRC())

	trackInfo := &router.Track{
		ID:    fmt.Sprintf("%s-%d", p.ID, track.SSRC()),
		PID:   p.ID,
		Label: track.Kind().String(),
		Kind:  track.Kind(),
		SSRC:  track.SSRC(),
	}
	r.AddTrack(trackInfo)

	room_.BroadcastParticipant("track-added", trackInfo)
}

func handlePeerMessage(room_ *room.Room, p *peer.Peer, data []byte) {
	var msg Message
	if err := json.Unmarshal(data, &msg); err != nil {
		return
	}

	switch msg.Type {
	case "chat":
		var chatData map[string]string
		if err := json.Unmarshal(msg.Data, &chatData); err == nil {
			room_.BroadcastParticipant("chat", map[string]interface{}{
				"from":    p.Name,
				"message": chatData["message"],
				"time":    time.Now().Unix(),
			})
		}
	}
}

func handleHealth(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]interface{}{
		"status":      "ok",
		"service":     "txhy-sfu",
		"rooms":       len(sfuInstance.GetRoomManager().ListRooms()),
		"peers":       sfuInstance.GetPeerCount(),
		"max_peers":   config_.WebRTC.MaxParticipants,
	})
}

func handleRooms(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	rooms := sfuInstance.GetRoomManager().ListRooms()
	roomList := make([]map[string]interface{}, 0, len(rooms))

	for _, room_ := range rooms {
		roomList = append(roomList, map[string]interface{}{
			"id":           room_.ID,
			"name":         room_.Name,
			"participants": room_.GetParticipantCount(),
			"created_at":   room_.createdAt,
		})
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]interface{}{
		"rooms": roomList,
	})
}

func handleCreateRoom(w http.ResponseWriter, r *http.Request) {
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

	room_, err := sfuInstance.GetRoomManager().CreateRoom(data.Name)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]interface{}{
		"room_id": room_.ID,
		"name":    room_.Name,
	})
}
