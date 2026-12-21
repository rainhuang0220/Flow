package sfu

import (
	"encoding/json"
	"time"

	"github.com/txhy/sfu/internal/peer"
	"github.com/txhy/sfu/internal/room"
)

func (s *Server) interactionAllowedLocked(p *peer.Peer) bool {
	policy := s.grants[p.RoomID]
	return !policy.InteractionPaused || (policy.HostPID > 0 && policy.HostPID == p.ParticipantID)
}

func (s *Server) audioProgress(p *peer.Peer, rm *room.Room) {
	s.admitMu.Lock()
	defer s.admitMu.Unlock()
	live := s.byPID[pidKey(p.RoomID, p.ParticipantID)]
	if live == nil || live.peer != p || time.Since(live.lastProgress) < 750*time.Millisecond {
		return
	}
	live.lastProgress = time.Now()
	_ = p.SendJSON("audio-progress", rm.Router.AudioProgress(p.ID))
}

// Content expires independently of the reconnect marker. During the
// second minute the same admitted seat can still recover fresh messages.
const (
	publicMessageTTL = time.Minute
	absentSeatTTL    = 2 * time.Minute
)

// Bounded in-memory public chat only. Admission already holds admitMu. A new
// seat gets no history, and a resumed seat only sees messages since departure.
type publicItem struct {
	at     time.Time
	sender int64
	data   json.RawMessage
}
type absence struct {
	at   time.Time
	lost bool
}
type roomHistory struct {
	items []publicItem
	away  map[int64]absence
}
type catchup struct {
	Tracked  bool              `json:"tracked"`
	Messages []json.RawMessage `json:"messages,omitempty"`
	Gap      bool              `json:"gap,omitempty"`
}

func (h *roomHistory) depart(pid int64, now time.Time) {
	h.away[pid] = absence{at: now}
}
func (h *roomHistory) trim(now time.Time) {
	for pid, a := range h.away {
		if now.Sub(a.at) > absentSeatTTL {
			delete(h.away, pid)
		}
	}
	for len(h.items) > 0 && (len(h.away) == 0 || len(h.items) > 64 || now.Sub(h.items[0].at) > publicMessageTTL) {
		for pid, a := range h.away {
			if !h.items[0].at.Before(a.at) {
				a.lost = true
				h.away[pid] = a
			}
		}
		h.items[0] = publicItem{}
		h.items = h.items[1:]
	}
}
func (h *roomHistory) forget(pid int64) {
	delete(h.away, pid)
	if len(h.away) == 0 {
		h.items = nil
	}
}

func (s *Server) rememberPublicLocked(p *peer.Peer, packet []byte, now time.Time) {
	h := s.history[p.RoomID]
	if h == nil || len(h.away) == 0 {
		return
	}
	var envelope peer.Message
	if json.Unmarshal(packet, &envelope) != nil {
		return
	}
	var item struct {
		Scope string `json:"scope"`
	}
	if json.Unmarshal(envelope.Data, &item) != nil || item.Scope != "room" {
		return
	}
	h.items = append(h.items, publicItem{now, p.ParticipantID, envelope.Data})
	h.trim(now)
}
func (s *Server) resumeRoomLocked(p *peer.Peer, now time.Time, returning bool) catchup {
	if s.history == nil {
		s.history = make(map[string]*roomHistory)
	}
	h := s.history[p.RoomID]
	if h == nil {
		h = &roomHistory{away: make(map[int64]absence)}
		s.history[p.RoomID] = h
	}
	h.trim(now)
	a, ok := h.away[p.ParticipantID]
	if !ok {
		return catchup{Gap: returning}
	}
	result := catchup{Gap: a.lost, Tracked: true}
	for _, it := range h.items {
		if it.sender != p.ParticipantID && !it.at.Before(a.at) {
			result.Messages = append(result.Messages, it.data)
		}
	}
	h.forget(p.ParticipantID)
	h.trim(now)
	return result
}
