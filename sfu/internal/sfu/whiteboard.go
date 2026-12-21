package sfu

import (
	"encoding/json"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/txhy/sfu/internal/peer"
	"github.com/txhy/sfu/internal/room"
)

var boardColor = regexp.MustCompile(`^#[a-fA-F0-9]{6}$`)

// The server assigns authorship and revision numbers. Only canonical, typed
// fields go out to other participants, never the member-supplied envelope.
func parseBoard(raw json.RawMessage) (string, room.BoardItem, bool) {
	var req struct {
		Op string `json:"op"`
		room.BoardItem
	}
	if len(raw) > maxBroadcastBytes || json.Unmarshal(raw, &req) != nil {
		return "", room.BoardItem{}, false
	}
	it := req.BoardItem
	switch req.Op {
	case "sync", "clear":
		return req.Op, room.BoardItem{}, true
	case "remove":
		return req.Op, room.BoardItem{ID: it.ID}, it.ID > 0
	case "edit", "add", "preview":
		if !boardColor.MatchString(it.Color) || it.X < 0 || it.X > 1200 || it.Y < 0 || it.Y > 750 {
			return "", room.BoardItem{}, false
		}
		if it.Text != "" {
			return req.Op, it, req.Op != "preview" && len(it.Points) == 0 && utf8.RuneCountInString(it.Text) <= 240 &&
				strings.TrimSpace(it.Text) != "" && it.Size >= 16 && it.Size <= 96
		}
		if req.Op == "edit" || it.Size < 1 || it.Size > 16 || len(it.Points) < 2 || len(it.Points) > 2048 || len(it.Points)%2 != 0 {
			return "", room.BoardItem{}, false
		}
		for i, n := range it.Points {
			if n < 0 || n > 1200 || (i%2 == 1 && n > 750) {
				return "", room.BoardItem{}, false
			}
		}
		if req.Op == "preview" && len(it.Points) > 256 {
			return "", room.BoardItem{}, false
		}
		return req.Op, it, true
	}
	return "", room.BoardItem{}, false
}

func (s *Server) handleBoard(p *peer.Peer, rm *room.Room, raw json.RawMessage) {
	op, item, valid := parseBoard(raw)
	reject := func(reason string) {
		_ = p.SendJSON("board", map[string]any{"op": "error", "reason": reason})
	}
	if !valid {
		reject("invalid")
		return
	}
	s.admitMu.Lock()
	defer s.admitMu.Unlock()
	live := s.byPID[pidKey(rm.ID, p.ParticipantID)]
	if live == nil || live.peer != p || rm.IsClosed() {
		return
	}
	if op != "sync" && !s.interactionAllowedLocked(p) {
		reject("paused")
		return
	}
	now := time.Now()
	b := &rm.Board
	if op == "sync" {
		if now.Sub(live.boardSync) < 500*time.Millisecond {
			reject("busy")
			return
		}
		live.boardSync = now
		_ = p.SendJSON("board", map[string]any{"op": "sync", "revision": b.Revision, "items": b.Items})
		return
	}
	if now.Sub(live.boardWindow) >= time.Second {
		live.boardWindow = now
		live.boardWrites = 0
	}
	live.boardWrites++
	if live.boardWrites > 24 {
		reject("busy")
		return
	}
	// An in-progress stroke is transient. Only the final full-resolution
	// stroke occupies space, advances the revision and has an undo target.
	if op == "preview" {
		item.Owner, item.ID = p.ParticipantID, 0
	} else {
		var reason string
		item, reason = b.Apply(op, p.ParticipantID, item)
		if reason != "" {
			reject(reason)
			return
		}
	}
	out, err := json.Marshal(map[string]any{"type": "board", "data": map[string]any{
		"op": op, "revision": b.Revision, "item": item,
	}})
	if err != nil {
		return
	}
	for _, other := range rm.Router.Peers() {
		if op != "preview" || other != p {
			_ = other.SendRaw(out)
		}
	}
}
