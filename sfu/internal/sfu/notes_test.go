package sfu

import (
	"github.com/google/uuid"
	"github.com/txhy/sfu/internal/peer"
	"github.com/txhy/sfu/internal/router"
	"strings"
	"testing"
	"time"
)

func TestNotesConsent(t *testing.T) {
	for _, reason := range []string{"withdraw", "join", "disconnect", "replace", "revoke", "expire", "finish"} {
		t.Run(reason, func(t *testing.T) {
			s := testServer(t)
			const room = "meeting"
			a := admitChat(t, s, room, 1, 1, "a", "林")
			b := admitChat(t, s, room, 2, 1, "b", "林")
			send := func(p *peer.Peer, op, id string) { s.handleNotes(p, mustChat(t, map[string]any{"op": op, "id": id})) }
			s.noteOwner = func(room string, pid, gen int64) bool { return pid == 1 }
			send(a, "request", uuid.NewString())
			if s.notes[room] != nil {
				t.Fatal("open room")
			}
			s.grants[room] = router.MediaPolicy{Hosted: true}
			send(b, "request", uuid.NewString())
			if s.notes[room] != nil {
				t.Fatal("non-host")
			}
			send(a, "request", uuid.NewString())
			n := s.notes[room]
			if n == nil || n.active() || !strings.Contains(drainRaw(b), "pending") {
				t.Fatal("missing consent")
			}
			send(a, "finish", n.id)
			send(b, "accept", uuid.NewString())
			send(a, "accept", n.id)
			if s.notes[room] != n || n.active() {
				t.Fatal("unauthorized")
			}
			send(b, "accept", n.id)
			if !n.active() || !strings.Contains(drainRaw(a), "active") {
				t.Fatal("missing start")
			}
			send(b, "finish", n.id)
			if s.notes[room] != n {
				t.Fatal("non-host commit")
			}
			switch reason {
			case "withdraw":
				send(b, "cancel", n.id)
			case "join":
				admitChat(t, s, room, 3, 1, "c", "新")
			case "replace":
				admitChat(t, s, room, 2, 2, "c", "林")
			case "revoke":
				s.revokeParticipant(room, 2, 1)
			case "disconnect":
				s.detach("b", room, 2, 1)
			case "expire":
				n.seen[b] = time.Now().Add(-13 * time.Second)
			}
			send(a, "finish", n.id)
			result := drainRaw(a)
			if s.notes[room] != nil || strings.Contains(result, "finished") != (reason == "finish") {
				t.Fatal(result)
			}
			s.byPID[pidKey(room, 1)].lastNoteCheck = time.Time{}
			send(a, "request", uuid.NewString())
			send(b, "accept", n.id)
			send(b, "cancel", n.id)
			if s.notes[room] == nil || s.notes[room].id == n.id || s.notes[room].members[b] {
				t.Fatal("replay")
			}
		})
	}
}

// A client which only presented the original transcript consent must never
// accidentally opt into translation, even if it knows the current request ID.
func TestNotesBilingualScope(t *testing.T) {
	s := testServer(t)
	const room = "meeting"
	a := admitChat(t, s, room, 1, 1, "a", "林")
	b := admitChat(t, s, room, 2, 1, "b", "林")
	s.noteOwner = func(room string, pid, gen int64) bool { return pid == 1 }
	s.grants[room] = router.MediaPolicy{Hosted: true}
	send := func(p *peer.Peer, op, id string) { s.handleNotes(p, mustChat(t, map[string]any{"op": op, "id": id})) }
	for _, bilingual := range []bool{true, false} {
		request, accept, wrong := "request", "accept", "accept-bilingual"
		if bilingual {
			request, accept, wrong = "request-bilingual", wrong, accept
		}
		s.byPID[pidKey(room, 1)].lastNoteCheck = time.Time{}
		send(a, request, uuid.NewString())
		n := s.notes[room]
		if n == nil || strings.Contains(drainRaw(b), `"bilingual":true`) != bilingual {
			t.Fatal("scope not announced")
		}
		send(b, wrong, n.id)
		if n.active() {
			t.Fatal("wrong scope accepted")
		}
		send(b, accept, n.id)
		if !n.active() || !strings.Contains(drainRaw(a), "active") {
			t.Fatal("no activation")
		}
		send(b, "cancel", n.id)
		if s.notes[room] != nil || !strings.Contains(drainRaw(a), "cancelled") {
			t.Fatal("not revoked")
		}
		drainRaw(b)
	}
}

func TestNotesHandoffAndConcurrentRevocation(t *testing.T) {
	s := testServer(t)
	const room = "handoff"
	a := admitChat(t, s, room, 1, 1, "a", "Z")
	b := admitChat(t, s, room, 2, 1, "b", "Z")
	s.grants[room] = router.MediaPolicy{Hosted: true}
	send := func(p *peer.Peer, op, id string) { s.handleNotes(p, mustChat(t, map[string]any{"op": op, "id": id})) }
	owner := int64(2)
	s.noteOwner = func(r string, pid, gen int64) bool { return r == room && pid == owner && gen == 1 }
	send(a, "request", uuid.NewString())
	if s.notes[room] != nil {
		t.Fatal("old host allowed")
	}
	send(b, "request", uuid.NewString())
	n := s.notes[room]
	if n == nil || n.owner != b {
		t.Fatal("successor not recognized")
	}
	send(a, "accept", n.id)
	owner = 1
	send(b, "finish", n.id)
	if s.notes[room] != nil || strings.Contains(drainRaw(b), "finished") {
		t.Fatal("ownership changed before finish")
	}
	s.byPID[pidKey(room, 1)].lastNoteCheck = time.Time{}
	send(a, "request", uuid.NewString())
	n = s.notes[room]
	send(b, "accept", n.id)
	s.noteOwner = func(string, int64, int64) bool {
		send(b, "cancel", n.id)
		return true
	}
	send(a, "finish", n.id)
	if s.notes[room] != nil || strings.Contains(drainRaw(a), "finished") {
		t.Fatal("late authorization overrode withdrawal")
	}
}

func TestSharedCaptionScopeAndRedelivery(t *testing.T) {
	s := testServer(t)
	const room = "open"
	a := admitChat(t, s, room, 1, 1, "a", "林")
	b := admitChat(t, s, room, 2, 1, "b", "林")
	s.noteOwner = func(_ string, pid, gen int64) bool { return pid == 1 && gen == 1 }
	send := func(p *peer.Peer, op, id string) { s.handleNotes(p, mustChat(t, map[string]any{"op": op, "id": id})) }
	send(b, "request-room-bilingual", uuid.NewString())
	if s.notes[room] != nil {
		t.Fatal("non-host")
	}
	send(a, "request-room-bilingual", uuid.NewString())
	n := s.notes[room]
	if n == nil || !n.shared || !n.bilingual || !strings.Contains(drainRaw(b), `"shared":true`) {
		t.Fatal("missing prompt")
	}
	n.lastReminder = time.Now().Add(-3 * time.Second)
	send(a, "check", n.id)
	if !strings.Contains(drainRaw(b), "pending") {
		t.Fatal("missed prompt not retried")
	}
	caption := func(p *peer.Peer) {
		s.handleCaption(p, mustChat(t, map[string]any{"id": n.id, "rows": []any{map[string]any{"participantId": 1, "text": "hello", "translation": "你好", "target": "zh"}}}))
	}
	send(b, "accept-bilingual", n.id)
	send(b, "accept-room", n.id)
	caption(a)
	if n.active() || strings.Contains(drainRaw(b), "hello") {
		t.Fatal("wrong scope or early delivery")
	}
	send(b, "accept-room-bilingual", n.id)
	if !n.active() || !strings.Contains(drainRaw(a), `"confirmed":2`) {
		t.Fatal("no unanimous consent")
	}
	send(a, "started", n.id)
	caption(b)
	if strings.Contains(drainRaw(a), "hello") {
		t.Fatal("guest sent captions")
	}
	caption(a)
	if !strings.Contains(drainRaw(b), "你好") {
		t.Fatal("guest did not receive captions")
	}
	send(b, "cancel", n.id)
	n.lastCaption = time.Time{}
	caption(a)
	if s.notes[room] != nil || strings.Contains(drainRaw(b), "hello") {
		t.Fatal("delivery after cancellation")
	}
}

func TestMeetingTranscriptIndependentAdmission(t *testing.T) {
	s := testServer(t)
	const room = "notes"
	a := admitChat(t, s, room, 1, 1, "a", "A")
	b := admitChat(t, s, room, 2, 1, "b", "B")
	s.noteOwner = func(_ string, pid, gen int64) bool { return pid == 1 }
	send := func(p *peer.Peer, op, id string) { s.handleNotes(p, mustChat(t, map[string]any{"op": op, "id": id})) }
	send(b, "record", uuid.NewString())
	if s.notes[room] != nil {
		t.Fatal("guest started recording")
	}
	send(a, "record", uuid.NewString())
	n := s.notes[room]
	if n == nil || !n.active() || n.members[b] || !strings.Contains(drainRaw(b), "transcript-state") {
		t.Fatal("host should start immediately and guest should receive notice")
	}
	send(b, "cancel", n.id)
	send(b, "accept-room", n.id)
	send(b, "join-recording", uuid.NewString())
	if s.notes[room] != n || n.members[b] {
		t.Fatal("guest cancelled or stale acceptance")
	}
	send(b, "join-recording", n.id)
	if !n.members[b] || !strings.Contains(drainRaw(a), `"b":2`) {
		t.Fatal("missing scoped approval")
	}
	c := admitChat(t, s, room, 3, 1, "c", "C")
	if !strings.Contains(drainRaw(c), "transcript-state") || n.members[c] {
		t.Fatal("late join")
	}
	s.revokeParticipant(room, 3, 1)
	d := admitChat(t, s, room, 2, 2, "d", "B")
	send(b, "join-recording", n.id)
	if s.notes[room] != n || n.members[b] || n.members[d] || len(n.members) != 2 {
		t.Fatal("consent crossed sockets")
	}
	send(d, "finish", n.id)
	s.detach("d", room, 2, 2)
	if s.notes[room] != n || len(n.members) != 1 {
		t.Fatal("guest affected host")
	}
	send(a, "finish", n.id)
	if s.notes[room] != nil {
		t.Fatal("cannot stop")
	}
}
