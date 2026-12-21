package sfu

import (
	"encoding/json"
	"strings"
	"time"

	"github.com/pion/webrtc/v4"
	"github.com/txhy/sfu/internal/peer"
	"github.com/txhy/sfu/internal/room"
)

// No frames are stored. A bounded set of normalized strokes lives only as
// long as this share on this livePeer. All access is serialized by admitMu.
type inkStroke struct {
	ID     string       `json:"id"`
	Owner  string       `json:"owner"`
	Color  string       `json:"color"`
	Points [][2]float64 `json:"points"`
	Done   bool         `json:"done"`
}
type inkPage struct {
	Share     string       `json:"share"`
	Revision  int          `json:"rev"`
	Strokes   []*inkStroke `json:"strokes"`
	Truncated bool         `json:"truncated"`
	count     int
}

// Invalidate on loss of permission even when a disconnected publisher cannot
// send stop. A later grant must not revive the previous screen or strokes.
func (s *Server) revokeInkLocked(roomID string) {
	policy := s.grants[roomID]
	for _, source := range s.byPID {
		if source.room != roomID || source.ink == nil || policy.Allows(webrtc.RTPCodecTypeVideo, source.pid) {
			continue
		}
		data, _ := json.Marshal(map[string]any{"type": "screen-share-stop", "share": source.ink.Share})
		packet, _ := json.Marshal(peer.Message{Type: "broadcast", From: source.id, Data: data})
		source.ink = nil
		for _, dest := range s.byPID {
			if dest.room == roomID && dest != source {
				_ = dest.peer.SendRaw(packet)
			}
		}
	}
}

func (s *Server) syncInkLocked(p *peer.Peer) {
	for _, source := range s.byPID {
		if source.room != p.RoomID || source.ink == nil || source.peer == p {
			continue
		}
		policy := s.grants[p.RoomID]
		if !policy.Allows(webrtc.RTPCodecTypeVideo, source.pid) {
			continue
		}
		data, _ := json.Marshal(map[string]any{"type": "screen-share-start", "share": source.ink.Share, "snapshot": source.ink})
		packet, _ := json.Marshal(peer.Message{Type: "broadcast", From: source.id, Data: data})
		_ = p.SendRaw(packet)
	}
}

type inkAction struct {
	Type     string       `json:"type"`
	Share    string       `json:"share"`
	Revision int          `json:"rev"`
	ID       string       `json:"id,omitempty"`
	Color    string       `json:"color,omitempty"`
	Points   [][2]float64 `json:"points,omitempty"`
	X        float64      `json:"x"`
	Y        float64      `json:"y"`
	W        float64      `json:"w"`
	H        float64      `json:"h"`
	Width    int          `json:"width"`
	Height   int          `json:"height"`
}

func parseInk(raw json.RawMessage) (inkAction, bool) {
	var a inkAction
	if len(raw) > maxBroadcastBytes {
		return a, false
	}
	fields, err := strictObject(raw)
	if err != nil {
		return a, false
	}
	typ, err := requiredString(fields, "type")
	if err != nil {
		return a, false
	}
	share, err := requiredString(fields, "share")
	if err != nil || !fits(share, 1, 80) {
		return a, false
	}
	allowed := map[string]bool{"type": true, "share": true, "rev": true}
	switch typ {
	case "screen-share-start", "screen-share-stop", "anno-clear":
	case "anno-start":
		allowed["id"], allowed["color"] = true, true
	case "anno-points":
		allowed["id"], allowed["points"] = true, true
	case "anno-end", "anno-undo":
		allowed["id"] = true
	case "anno-focus", "anno-laser":
		allowed["x"], allowed["y"] = true, true
		if typ == "anno-focus" {
			allowed["w"], allowed["h"] = true, true
		}
	case "anno-feedback":
		allowed["width"], allowed["height"] = true, true
	default:
		return a, false
	}
	if len(fields) != len(allowed) {
		return a, false
	}
	for k, v := range fields {
		if !allowed[k] || string(v) == "null" {
			return a, false
		}
	}
	if json.Unmarshal(raw, &a) != nil || a.Revision < 0 || (allowed["id"] && !fits(a.ID, 1, 80)) {
		return a, false
	}
	if allowed["color"] && !boardColor.MatchString(a.Color) {
		return a, false
	}
	if allowed["points"] {
		pts, err := pointsOf(fields["points"])
		if err != nil || len(pts) == 0 {
			return a, false
		}
		for _, pt := range pts {
			if pt[0] < 0 || pt[0] > 1 || pt[1] < 0 || pt[1] > 1 {
				return a, false
			}
		}
	}
	return a, a.X >= 0 && a.X <= 1 && a.Y >= 0 && a.Y <= 1 && a.W >= 0 && a.H >= 0 && a.W+a.X <= 1.000001 && a.H+a.Y <= 1.000001 && a.Width >= 0 && a.Width <= 16384 && a.Height >= 0 && a.Height <= 16384
}

func (page *inkPage) apply(a inkAction, owner string) bool {
	if a.Revision != page.Revision {
		return false
	}
	if a.Type == "anno-clear" {
		*page = inkPage{Share: page.Share, Revision: page.Revision + 1}
		return true
	}
	for i, stroke := range page.Strokes {
		if stroke.ID != a.ID {
			continue
		}
		if stroke.Owner != owner {
			return false
		}
		switch a.Type {
		case "anno-undo":
			if !stroke.Done {
				return false
			}
			page.count -= len(stroke.Points)
			page.Strokes = append(page.Strokes[:i], page.Strokes[i+1:]...)
		case "anno-points":
			if stroke.Done || len(a.Points)+page.count > 12000 {
				return false
			}
			stroke.Points = append(stroke.Points, a.Points...)
			page.count += len(a.Points)
		case "anno-end":
			if stroke.Done {
				return false
			}
			stroke.Done = true
		default:
			return false
		}
		return true
	}
	if a.Type != "anno-start" || !strings.HasPrefix(a.ID, owner+"-") {
		return false
	}
	for len(page.Strokes) >= 128 || page.count > 10000 {
		page.Truncated = true
		page.count -= len(page.Strokes[0].Points)
		page.Strokes = page.Strokes[1:]
	}
	page.Strokes = append(page.Strokes, &inkStroke{ID: a.ID, Color: a.Color, Owner: owner})
	return true
}

func (s *Server) handleInk(p *peer.Peer, rm *room.Room, raw json.RawMessage) {
	a, ok := parseInk(raw)
	var data json.RawMessage
	if !ok {
		var err error
		data, err = canonicalMemberBroadcast(raw)
		if err != nil || json.Unmarshal(data, &a) != nil {
			p.SendError("invalid annotation")
			return
		}
	}
	s.admitMu.Lock()
	defer s.admitMu.Unlock()
	live := s.byPID[pidKey(rm.ID, p.ParticipantID)]
	if live == nil || live.peer != p || rm.IsClosed() {
		return
	}
	policy := s.grants[rm.ID]
	if a.Type != "screen-share-stop" && !s.interactionAllowedLocked(p) {
		return
	}
	if a.Type == "anno-clear" && policy.HostPID != p.ParticipantID && (ok || policy.HostPID != 0) {
		return
	}
	if a.Type == "screen-share-start" && policy.Hosted && policy.ScreenPID != p.ParticipantID {
		return
	}
	now := time.Now()
	if now.Sub(live.inkWindow) >= time.Second {
		live.inkWindow = now
		live.inkWrites = 0
	}
	live.inkWrites++
	if live.inkWrites > 80 && a.Type != "screen-share-stop" {
		return
	}
	var target *livePeer
	if ok {
		for _, other := range s.byPID {
			if other.room == rm.ID && other.ink != nil && other.ink.Share == a.Share {
				target = other
				break
			}
		}
		switch a.Type {
		case "screen-share-start":
			if target != nil {
				return
			}
			live.ink = &inkPage{Share: a.Share}
		case "screen-share-stop":
			if target != live {
				return
			}
			live.ink = nil
		default:
			if target == nil || !policy.Allows(webrtc.RTPCodecTypeVideo, target.pid) {
				return
			}
			switch a.Type {
			case "anno-focus", "anno-laser":
				if target != live {
					return
				}
			case "anno-feedback":
				if target == live {
					return
				}
			default:
				if !target.ink.apply(a, p.ID) {
					return
				}
			}
		}
		data, _ = json.Marshal(a)
	}
	if a.Type == "screen-share-start" {
		rm.Router.ResumePublication(p, webrtc.RTPCodecTypeVideo)
	}
	out, _ := json.Marshal(peer.Message{Type: "broadcast", From: p.ID, Data: data})
	for _, other := range rm.Router.Peers() {
		if other == p || (a.Type == "anno-feedback" && other != target.peer) {
			continue
		}
		_ = other.SendRaw(out)
	}
}
