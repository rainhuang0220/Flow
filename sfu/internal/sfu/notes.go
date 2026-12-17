package sfu

import (
	"encoding/json"
	"time"

	"github.com/google/uuid"
	"github.com/txhy/sfu/internal/peer"
)

// Protected by admitMu. Each consent belongs to one admitted socket and one
// server-generated request, never to a display name, a user or a floor holder.
type noteRequest struct {
	id, nonce string
	owner     *peer.Peer
	bilingual bool
	members   map[*peer.Peer]bool
	seen      map[*peer.Peer]time.Time
}

func (n *noteRequest) active() bool {
	for _, yes := range n.members {
		if !yes {
			return false
		}
	}
	return true
}
func (n *noteRequest) valid(now time.Time) bool {
	for _, last := range n.seen {
		if now.Sub(last) > 12*time.Second {
			return false
		}
	}
	return true
}
func (n *noteRequest) send(p *peer.Peer, state string) bool {
	b, err := json.Marshal(map[string]any{"type": "broadcast", "data": map[string]any{
		"type": "note-state", "source": "sfu", "state": state, "id": n.id, "nonce": n.nonce, "accepted": n.members[p], "owner": p == n.owner, "bilingual": n.bilingual,
	}})
	return err == nil && p.TrySendRaw(b) == nil
}
func (s *Server) endNotesLocked(room, state string) {
	n := s.notes[room]
	if n == nil {
		return
	}
	delete(s.notes, room)
	for p := range n.members {
		n.send(p, state)
	}
}

// Check current ownership when opening and committing a transcript. Spring
// can transfer the room to an already connected participant on host leave.
// Never block other rooms or a concurrent withdrawal on the HTTP call.
func (s *Server) verifyNoteOwner(p *peer.Peer, finishing bool, id string) bool {
	s.admitMu.Lock()
	room := p.RoomID
	live := s.byPID[pidKey(room, p.ParticipantID)]
	n := s.notes[room]
	now := time.Now()
	if live == nil || live.peer != p || !s.grants[room].Hosted || s.noteOwner == nil ||
		(finishing && (n == nil || n.id != id || n.owner != p || !n.active())) ||
		(!finishing && ((n != nil && n.valid(now)) || now.Sub(live.lastNoteCheck) < time.Second)) {
		s.admitMu.Unlock()
		return false
	}
	if !finishing {
		live.lastNoteCheck = now
	}
	gen := live.gen
	s.admitMu.Unlock()
	if s.noteOwner(room, p.ParticipantID, gen) {
		// The caller rechecks the live socket, request ID, policy and
		// consent under admitMu, including any changes during this call.
		return true
	}
	s.admitMu.Lock()
	defer s.admitMu.Unlock()
	if finishing && s.notes[room] == n {
		s.endNotesLocked(room, "cancelled")
	} else if !finishing && s.byPID[pidKey(room, p.ParticipantID)] == live {
		denied := noteRequest{id: uuid.NewString(), nonce: id, owner: p}
		denied.send(p, "cancelled")
	}
	return false
}

func (s *Server) handleNotes(p *peer.Peer, raw json.RawMessage) {
	if len(raw) > 256 {
		return
	}
	fields, err := strictObject(raw)
	if err != nil || len(fields) != 2 {
		return
	}
	op, err := requiredString(fields, "op")
	id, idErr := requiredString(fields, "id")
	if err != nil || idErr != nil || len(id) != 36 {
		return
	}
	if _, err = uuid.Parse(id); err != nil {
		return
	}
	if (op == "request" || op == "request-bilingual" || op == "finish") && !s.verifyNoteOwner(p, op == "finish", id) {
		return
	}
	s.admitMu.Lock()
	defer s.admitMu.Unlock()
	room := p.RoomID
	live := s.byPID[pidKey(room, p.ParticipantID)]
	if live == nil || live.peer != p || !s.grants[room].Hosted {
		return
	}
	n := s.notes[room]
	now := time.Now()
	if n != nil && !n.valid(now) {
		s.endNotesLocked(room, "cancelled")
		n = nil
	}
	if op == "request" || op == "request-bilingual" {
		if n != nil {
			return
		}
		n = &noteRequest{
			id: uuid.NewString(), nonce: id, owner: p, bilingual: op == "request-bilingual",
			members: map[*peer.Peer]bool{}, seen: map[*peer.Peer]time.Time{},
		}
		for _, member := range s.byPID {
			if member.room == room {
				n.members[member.peer] = member.peer == p
				n.seen[member.peer] = now
			}
		}
		s.notes[room] = n
	} else {
		if n == nil || n.id != id {
			return
		}
		if _, ok := n.members[p]; !ok {
			return
		}
		switch op {
		case "cancel":
			s.endNotesLocked(room, "cancelled")
			return
		case "finish":
			if n.owner == p && n.active() {
				s.endNotesLocked(room, "finished")
			}
			return
		case "accept", "accept-bilingual":
			if n.members[p] || n.bilingual != (op == "accept-bilingual") {
				return
			}
			n.members[p] = true
		case "check":
			n.seen[p] = now
		default:
			return
		}
	}
	state := "pending"
	if n.active() {
		state = "active"
	}
	// A failed notification cannot authorize the organizer. Notify them last.
	for member := range n.members {
		if member != n.owner && (op != "check" || member == p) && !n.send(member, state) {
			s.endNotesLocked(room, "cancelled")
			return
		}
	}
	if (op != "check" || p == n.owner) && !n.send(n.owner, state) {
		s.endNotesLocked(room, "cancelled")
	}
}
