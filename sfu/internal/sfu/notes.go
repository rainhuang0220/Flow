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
	recording    bool
	started      bool
	id, nonce    string
	owner        *peer.Peer
	bilingual    bool
	shared       bool
	lastCaption  time.Time
	lastReminder time.Time
	members      map[*peer.Peer]bool
	seen         map[*peer.Peer]time.Time
}

func (n *noteRequest) active() bool {
	if n.recording {
		return n.members[n.owner]
	}
	for _, yes := range n.members {
		if !yes {
			return false
		}
	}
	return true
}
func (n *noteRequest) valid(now time.Time) bool {
	if n.recording {
		return now.Sub(n.seen[n.owner]) <= 12*time.Second
	}
	for _, last := range n.seen {
		if now.Sub(last) > 12*time.Second {
			return false
		}
	}
	return true
}
func (n *noteRequest) send(p *peer.Peer, state string) bool {
	if n.recording {
		data := map[string]any{"type": "transcript-state", "source": "sfu", "state": state, "id": n.id, "owner": p == n.owner, "accepted": n.members[p]}
		if p == n.owner {
			allowed := map[string]int64{}
			for member, ok := range n.members {
				if ok {
					allowed[member.ID] = member.ParticipantID
				}
			}
			data["allowed"] = allowed
			data["nonce"] = n.nonce
		}
		b, err := json.Marshal(map[string]any{"type": "broadcast", "data": data})
		return err == nil && p.TrySendRaw(b) == nil
	}
	confirmed := 0
	for _, ok := range n.members {
		if ok {
			confirmed++
		}
	}
	b, err := json.Marshal(map[string]any{"type": "broadcast", "data": map[string]any{
		"type": "note-state", "source": "sfu", "state": state, "id": n.id, "nonce": n.nonce, "accepted": n.members[p], "owner": p == n.owner, "bilingual": n.bilingual, "shared": n.shared, "started": n.started, "confirmed": confirmed, "total": len(n.members),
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
func (s *Server) verifyNoteOwner(p *peer.Peer, finishing, shared bool, id string) bool {
	s.admitMu.Lock()
	room := p.RoomID
	live := s.byPID[pidKey(room, p.ParticipantID)]
	n := s.notes[room]
	now := time.Now()
	if live == nil || live.peer != p || (!finishing && !shared && !s.grants[room].Hosted) || s.noteOwner == nil ||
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
	// Shared captions require their own explicit opt-in. Older clients
	// presenting host-only consent cannot authorize this scope.
	shared := op == "request-room" || op == "request-room-bilingual"
	opening := op == "record" || shared || op == "request" || op == "request-bilingual"
	if (opening || op == "finish") && !s.verifyNoteOwner(p, op == "finish", shared || op == "record", id) {
		return
	}
	s.admitMu.Lock()
	defer s.admitMu.Unlock()
	room := p.RoomID
	live := s.byPID[pidKey(room, p.ParticipantID)]
	if live == nil || live.peer != p || (opening && op != "record" && !shared && !s.grants[room].Hosted) {
		return
	}
	n := s.notes[room]
	now := time.Now()
	if n != nil && !n.valid(now) {
		s.endNotesLocked(room, "cancelled")
		n = nil
	}
	if opening {
		if n != nil {
			return
		}
		n = &noteRequest{
			recording: op == "record", id: uuid.NewString(), nonce: id, owner: p, bilingual: op == "request-bilingual" || op == "request-room-bilingual", shared: shared, lastReminder: now,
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
		if op == "abort-request" && n != nil && n.owner == p && n.nonce == id {
			s.endNotesLocked(room, "cancelled")
			return
		}
		if n == nil || n.id != id {
			return
		}
		if _, ok := n.members[p]; !ok {
			return
		}
		switch op {
		case "join-recording":
			if !n.recording || n.members[p] {
				return
			}
			n.members[p] = true
			n.send(p, "active")
			n.send(n.owner, "active")
			return
		case "cancel":
			if n.recording && n.owner != p {
				return
			}
			s.endNotesLocked(room, "cancelled")
			return
		case "finish":
			if n.owner == p && n.active() {
				s.endNotesLocked(room, "finished")
			}
			return
		case "accept", "accept-bilingual", "accept-room", "accept-room-bilingual":
			if n.recording || n.members[p] || n.shared != (op == "accept-room" || op == "accept-room-bilingual") ||
				n.bilingual != (op == "accept-bilingual" || op == "accept-room-bilingual") {
				return
			}
			n.members[p] = true
			n.seen[p] = now
		case "started":
			if !n.shared || !n.active() || n.started || n.owner != p {
				return
			}
			n.started = true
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
	// A participant may have received the very first event before
	// their connection became ready. Reoffer only the outstanding prompt.
	remind := op == "check" && p == n.owner && (n.recording || state == "pending") && now.Sub(n.lastReminder) >= 2*time.Second
	if remind {
		n.lastReminder = now
	}
	// A failed notification cannot authorize the organizer. Notify them last.
	for member := range n.members {
		if member != n.owner && (op != "check" || member == p || (remind && !n.members[member])) && !n.send(member, state) && !n.recording {
			s.endNotesLocked(room, "cancelled")
			return
		}
	}
	if (op != "check" || p == n.owner) && !n.send(n.owner, state) {
		s.endNotesLocked(room, "cancelled")
	}
}

// Captions are ephemeral. Never persist a body, fan out an untrusted
// broadcast or carry a row into another membership generation.
func (s *Server) handleCaption(p *peer.Peer, raw json.RawMessage) {
	if len(raw) > 16384 {
		return
	}
	var in struct {
		ID   string `json:"id"`
		Rows []struct {
			PID         int64  `json:"participantId"`
			Text        string `json:"text"`
			Translation string `json:"translation"`
			Target      string `json:"target"`
			Partial     bool   `json:"partial"`
		} `json:"rows"`
	}
	if json.Unmarshal(raw, &in) != nil || len(in.Rows) == 0 || len(in.Rows) > 2 {
		return
	}
	s.admitMu.Lock()
	defer s.admitMu.Unlock()
	n := s.notes[p.RoomID]
	now := time.Now()
	if n == nil || n.owner != p || !n.shared || !n.started || n.id != in.ID || !n.active() || !n.valid(now) || now.Sub(n.lastCaption) < 80*time.Millisecond {
		return
	}
	n.lastCaption = now
	rows := make([]map[string]any, 0, len(in.Rows))
	for _, row := range in.Rows {
		sender := s.byPID[pidKey(p.RoomID, row.PID)]
		if sender == nil || !n.members[sender.peer] || len(row.Text) == 0 || len(row.Text) > 3072 || len(row.Translation) > 3072 {
			return
		}
		out := map[string]any{"participantId": row.PID, "text": row.Text, "partial": row.Partial}
		if row.Translation != "" {
			if !n.bilingual || (row.Target != "zh" && row.Target != "en") {
				return
			}
			out["translation"] = map[string]string{"text": row.Translation, "target": row.Target}
		}
		rows = append(rows, out)
	}
	msg, err := json.Marshal(map[string]any{"type": "broadcast", "data": map[string]any{
		"type": "note-caption", "source": "sfu", "id": n.id, "rows": rows,
	}})
	if err != nil {
		return
	}
	for member := range n.members {
		if member != p {
			_ = member.TrySendRaw(msg)
		}
	}
}

// A transcript belongs to the initiating socket. Changes to other seats
// only invalidate those sockets, even when the participant ID is reused.
func (s *Server) removeNotesPeerLocked(room string, p *peer.Peer) {
	n := s.notes[room]
	if n == nil {
		return
	}
	if !n.recording || n.owner == p {
		s.endNotesLocked(room, "cancelled")
		return
	}
	delete(n.members, p)
	delete(n.seen, p)
	n.send(n.owner, "active")
}

func (s *Server) addNotesPeerLocked(room string, p *peer.Peer) {
	n := s.notes[room]
	if n == nil || !n.recording {
		return
	}
	if !n.valid(time.Now()) {
		s.endNotesLocked(room, "cancelled")
		return
	}
	n.members[p] = false
	n.send(p, "active")
}
