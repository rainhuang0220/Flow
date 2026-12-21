package sfu

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/txhy/sfu/internal/peer"
)

const (
	chatVersion       = 1
	chatTextMax       = 2000
	chatIDMin         = 8
	chatIDMax         = 80
	chatRateCount     = 20
	chatRateWindow    = 10 * time.Second
	chatRememberLimit = 128
)

// chatRequest is one member chat after the original bytes have been rejected.
// The sender is never taken from this payload. It comes from the admitted socket.
type chatRequest struct {
	V               int64
	Scope           string
	Recipient       int64
	ClientMessageID string
	Text            string
}

type chatRecord struct {
	scope        string
	sender       int64
	recipient    int64
	id           string
	room         string
	acknowledged bool
}

func parseChat(raw json.RawMessage) (chatRequest, error) {
	fields, err := strictObject(raw)
	if err != nil {
		return chatRequest{}, errBroadcastRejected
	}
	for key := range fields {
		switch key {
		case "v", "scope", "clientMessageId", "text", "recipientParticipantId":
		default:
			return chatRequest{}, errBroadcastRejected
		}
	}
	version, err := requiredInt(fields, "v")
	if err != nil || version != chatVersion {
		return chatRequest{}, errBroadcastRejected
	}
	scope, err := requiredString(fields, "scope")
	if err != nil || (scope != "room" && scope != "direct") {
		return chatRequest{}, errBroadcastRejected
	}
	id, err := requiredString(fields, "clientMessageId")
	if err != nil || !chatID(id) {
		return chatRequest{}, errBroadcastRejected
	}
	text, err := requiredString(fields, "text")
	if err != nil || !chatTextOK(text) {
		return chatRequest{}, errBroadcastRejected
	}
	var recipient int64
	if scope == "direct" {
		recipient, err = requiredInt(fields, "recipientParticipantId")
		if err != nil || recipient <= 0 {
			return chatRequest{}, errBroadcastRejected
		}
	} else if _, ok := fields["recipientParticipantId"]; ok {
		return chatRequest{}, errBroadcastRejected
	}
	return chatRequest{V: version, Scope: scope, Recipient: recipient, ClientMessageID: id, Text: text}, nil
}

func requiredInt(fields map[string]json.RawMessage, key string) (int64, error) {
	raw, ok := fields[key]
	if !ok {
		return 0, errBroadcastRejected
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	var number json.Number
	if err := dec.Decode(&number); err != nil {
		return 0, errBroadcastRejected
	}
	var extra json.RawMessage
	if err := dec.Decode(&extra); !errors.Is(err, io.EOF) {
		return 0, errBroadcastRejected
	}
	value, err := number.Int64()
	if err != nil || number.String() != strconv.FormatInt(value, 10) {
		return 0, errBroadcastRejected
	}
	return value, nil
}

func chatID(id string) bool {
	if len(id) < chatIDMin || len(id) > chatIDMax {
		return false
	}
	for i := 0; i < len(id); i++ {
		c := id[i]
		switch {
		case c >= 'a' && c <= 'z', c >= 'A' && c <= 'Z', c >= '0' && c <= '9', c == '_', c == '-':
		default:
			return false
		}
	}
	return true
}

func chatTextOK(text string) bool {
	count := utf8.RuneCountInString(text)
	if count < 1 || count > chatTextMax || strings.TrimSpace(text) == "" {
		return false
	}
	for _, r := range text {
		if r == '\n' || r == '\t' {
			continue
		}
		if r < 0x20 || r == 0x7f || (r >= 0x202A && r <= 0x202E) || (r >= 0x2066 && r <= 0x2069) {
			return false
		}
	}
	return true
}

func (s *Server) handleChat(p *peer.Peer, raw json.RawMessage) {
	req, err := parseChat(raw)
	if err != nil {
		if fields, parseErr := strictObject(raw); parseErr == nil {
			id, _ := requiredString(fields, "clientMessageId")
			if chatID(id) {
				s.replyChat(p, chatRequest{ClientMessageID: id}, "rejected")
				return
			}
		}
		p.SendError("chat rejected")
		return
	}
	// Pin the connection generation until delivery and receipt registration
	// finish. An ACK from the target also takes this lock.
	s.admitMu.Lock()
	defer s.admitMu.Unlock()
	if s.currentPeerLocked(p.RoomID, p.ParticipantID) != p {
		s.replyChat(p, req, "superseded")
		return
	}
	if req.Scope == "room" && !s.interactionAllowedLocked(p) {
		s.replyChat(p, req, "rejected")
		return
	}
	if record, ok := s.chatKept[chatKey(p.RoomID, p.ParticipantID, req.ClientMessageID)]; ok {
		if record.scope != req.Scope || record.recipient != req.Recipient {
			s.replyChat(p, req, "rejected")
			return
		}
		s.replyChat(p, req, "accepted")
		if record.acknowledged {
			s.sendChatReceipt(p, record)
		}
		return
	}
	if req.Scope == "direct" && req.Recipient == p.ParticipantID {
		s.replyChat(p, req, "rejected")
		return
	}
	if !s.chatAllowLocked(p.RoomID, p.ParticipantID, time.Now()) {
		s.replyChat(p, req, "rate_limited")
		return
	}
	targets, status := s.chatTargetsLocked(p, req)
	if status != "" {
		s.replyChat(p, req, status)
		return
	}
	body, err := chatWire(p, req)
	if err != nil {
		s.replyChat(p, req, "rejected")
		return
	}
	for _, target := range targets {
		err := target.TrySendRaw(body)
		if err == nil {
			continue
		}
		if errors.Is(err, peer.ErrQueueFull) {
			s.replyChat(p, req, "queue_full")
			return
		}
		if req.Scope == "direct" {
			s.replyChat(p, req, "recipient_left")
			return
		}
	}
	if req.Scope == "room" {
		s.rememberPublicLocked(p, body, time.Now())
	}
	s.rememberChatLocked(p, req)
	s.replyChat(p, req, "accepted")
}

func (s *Server) handleChatAck(p *peer.Peer, raw json.RawMessage) {
	id, sender, err := parseChatAck(raw)
	s.admitMu.Lock()
	defer s.admitMu.Unlock()
	if err != nil || s.currentPeerLocked(p.RoomID, p.ParticipantID) != p {
		p.SendError("chat ack rejected")
		return
	}
	key := chatKey(p.RoomID, sender, id)
	rec, ok := s.chatKept[key]
	if !ok || rec.scope != "direct" || rec.recipient != p.ParticipantID || rec.room != p.RoomID {
		p.SendError("chat ack rejected")
		return
	}
	rec.acknowledged = true
	s.chatKept[key] = rec
	if current := s.currentPeerLocked(rec.room, rec.sender); current != nil {
		s.sendChatReceipt(current, rec)
	}
}

func (s *Server) sendChatReceipt(current *peer.Peer, rec chatRecord) {
	payload, err := json.Marshal(map[string]any{
		"v":                      chatVersion,
		"clientMessageId":        rec.id,
		"status":                 "received",
		"recipientParticipantId": rec.recipient,
		"senderParticipantId":    rec.sender,
	})
	if err != nil {
		return
	}
	frame, err := json.Marshal(peer.Message{Type: "chat-receipt", Data: payload})
	if err != nil {
		return
	}
	_ = current.TrySendRaw(frame)
}

func parseChatAck(raw json.RawMessage) (string, int64, error) {
	fields, err := strictObject(raw)
	if err != nil {
		return "", 0, errBroadcastRejected
	}
	for key := range fields {
		switch key {
		case "v", "clientMessageId", "senderParticipantId":
		default:
			return "", 0, errBroadcastRejected
		}
	}
	version, err := requiredInt(fields, "v")
	if err != nil || version != chatVersion {
		return "", 0, errBroadcastRejected
	}
	id, err := requiredString(fields, "clientMessageId")
	if err != nil || !chatID(id) {
		return "", 0, errBroadcastRejected
	}
	sender, err := requiredInt(fields, "senderParticipantId")
	if err != nil || sender <= 0 {
		return "", 0, errBroadcastRejected
	}
	return id, sender, nil
}

func (s *Server) replyChat(p *peer.Peer, req chatRequest, status string) {
	payload := map[string]any{
		"v":               chatVersion,
		"clientMessageId": req.ClientMessageID,
		"status":          status,
		"scope":           req.Scope,
	}
	if req.Scope == "direct" && req.Recipient > 0 {
		payload["recipientParticipantId"] = req.Recipient
	}
	_ = p.SendJSON("chat-result", payload)
}

func chatWire(p *peer.Peer, req chatRequest) ([]byte, error) {
	data := map[string]any{
		"v":                   chatVersion,
		"scope":               req.Scope,
		"clientMessageId":     req.ClientMessageID,
		"text":                req.Text,
		"senderParticipantId": p.ParticipantID,
		"senderName":          p.Name,
	}
	if req.Scope == "direct" {
		data["recipientParticipantId"] = req.Recipient
	}
	raw, err := json.Marshal(data)
	if err != nil {
		return nil, err
	}
	return json.Marshal(peer.Message{Type: "chat-message", Data: raw})
}

func (s *Server) currentPeerLocked(room string, pid int64) *peer.Peer {
	live := s.byPID[pidKey(room, pid)]
	if live == nil || live.room != room {
		return nil
	}
	return live.peer
}

func (s *Server) chatTargetsLocked(p *peer.Peer, req chatRequest) ([]*peer.Peer, string) {
	if req.Scope == "direct" {
		live := s.byPID[pidKey(p.RoomID, req.Recipient)]
		if live == nil || live.peer == nil || live.room != p.RoomID {
			return nil, "recipient_left"
		}
		return []*peer.Peer{live.peer}, ""
	}
	targets := make([]*peer.Peer, 0)
	for _, live := range s.byPID {
		if live.room == p.RoomID && live.peer != nil && live.peer != p {
			targets = append(targets, live.peer)
		}
	}
	return targets, ""
}

func (s *Server) chatAllowLocked(room string, pid int64, now time.Time) bool {
	if s.chatHits == nil {
		s.chatHits = map[string][]time.Time{}
	}
	key := pidKey(room, pid)
	cutoff := now.Add(-chatRateWindow)
	kept := s.chatHits[key][:0]
	for _, at := range s.chatHits[key] {
		if at.After(cutoff) {
			kept = append(kept, at)
		}
	}
	if len(kept) >= chatRateCount {
		s.chatHits[key] = kept
		return false
	}
	s.chatHits[key] = append(kept, now)
	return true
}

func (s *Server) rememberChatLocked(p *peer.Peer, req chatRequest) {
	if s.chatKept == nil {
		s.chatKept = map[string]chatRecord{}
		s.chatOrder = map[string][]string{}
	}
	key := chatKey(p.RoomID, p.ParticipantID, req.ClientMessageID)
	s.chatKept[key] = chatRecord{
		scope: req.Scope, sender: p.ParticipantID, recipient: req.Recipient,
		id: req.ClientMessageID, room: p.RoomID,
	}
	bucket := pidKey(p.RoomID, p.ParticipantID)
	order := append(s.chatOrder[bucket], key)
	if len(order) > chatRememberLimit {
		delete(s.chatKept, order[0])
		order = order[1:]
	}
	s.chatOrder[bucket] = order
}

func chatKey(room string, sender int64, id string) string {
	return room + "\x00" + strconv.FormatInt(sender, 10) + "\x00" + id
}
