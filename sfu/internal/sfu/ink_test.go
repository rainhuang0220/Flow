package sfu

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/txhy/sfu/internal/peer"
	"github.com/txhy/sfu/internal/router"
)

func TestInkShareOwnershipAndRecovery(t *testing.T) {
	s := testServer(t)
	const room = "demo"
	host := admitChat(t, s, room, 1, 1, "host", "Host")
	sharer := admitChat(t, s, room, 2, 1, "screen", "Screen")
	student := admitChat(t, s, room, 3, 1, "student", "Student")
	rm, _ := s.rooms.GetRoom(room)
	s.grants[room] = router.MediaPolicy{HostPID: 1}
	send := func(p *peer.Peer, raw string) { s.handleBroadcast(p, rm, json.RawMessage(raw)) }
	start := `{"type":"screen-share-start","share":"s1","rev":0}`
	stroke := `{"type":"anno-start","share":"s1","rev":0,"id":"student-1","color":"#2563eb"}`
	end := `{"type":"anno-end","share":"s1","rev":0,"id":"student-1"}`
	undo := `{"type":"anno-undo","share":"s1","rev":0,"id":"student-1"}`
	clear := `{"type":"anno-clear","share":"s1","rev":0}`
	feedback := `{"type":"anno-feedback","share":"s1","rev":0,"width":1920,"height":1080}`
	laser := `{"type":"anno-laser","share":"s1","rev":0,"x":0.1,"y":0.4}`
	send(sharer, start)
	s.grants[room] = router.MediaPolicy{HostPID: 2, InteractionPaused: true}
	send(student, stroke)
	send(student, `{"type":"anno-start","id":"student-old","color":"#2563eb"}`)
	send(student, `{"type":"screen-share-start","share":"blocked","rev":0}`)
	if got := drainRaw(host); strings.Contains(got, "student-") || strings.Contains(got, "blocked") {
		t.Fatal("paused member broadcast", got)
	}
	s.admitMu.Lock()
	s.syncInkLocked(host)
	s.admitMu.Unlock()
	if got := drainRaw(host); strings.Contains(got, "student-") || strings.Contains(got, "blocked") || !strings.Contains(got, "s1") {
		t.Fatal("paused member modified shared snapshot", got)
	}
	s.grants[room] = router.MediaPolicy{HostPID: 1}
	send(student, stroke)
	send(student, `{"type":"anno-points","share":"s1","rev":0,"id":"student-1","points":[[0.4,0.6],[0.9,0.1]]}`)
	send(student, end)
	if got := drainRaw(host); !strings.Contains(got, "student-1") {
		t.Fatal(got)
	}
	drainRaw(sharer)
	send(sharer, clear)
	send(sharer, undo)
	send(student, laser)
	send(student, feedback)
	if got := drainRaw(host); got != "" {
		t.Fatalf("untrusted action forwarded: %s", got)
	}
	if got := drainRaw(sharer); !strings.Contains(got, "anno-feedback") {
		t.Fatal(got)
	}
	send(sharer, laser)
	if got := drainRaw(host); !strings.Contains(got, "anno-laser") {
		t.Fatal(got)
	}
	sync := func() string {
		s.admitMu.Lock()
		defer s.admitMu.Unlock()
		s.syncInkLocked(host)
		return drainRaw(host)
	}
	if got := sync(); !strings.Contains(got, `"owner":"student"`) || !strings.Contains(got, `"done":true`) || strings.Contains(got, "anno-laser") {
		t.Fatal(got)
	}
	send(student, undo)
	if got := drainRaw(host); !strings.Contains(got, "anno-undo") {
		t.Fatal(got)
	}
	if got := sync(); strings.Contains(got, "student-1") {
		t.Fatal(got)
	}
	send(student, stroke)
	drainRaw(host)
	send(host, clear)
	send(student, stroke)
	if got := sync(); strings.Contains(got, "student-1") || !strings.Contains(got, `"rev":1`) {
		t.Fatal(got)
	}
	replacement := admitChat(t, s, room, 2, 2, "new-screen", "Screen")
	send(sharer, start)
	if got := sync(); got != "" {
		t.Fatal("obsolete source revived", got)
	}
	send(replacement, `{"type":"screen-share-start","share":"s2","rev":0}`)
	drainRaw(host)
	send(student, stroke)
	if got := sync(); strings.Contains(got, "student-1") || !strings.Contains(got, "s2") {
		t.Fatal(got)
	}
	send(replacement, `{"type":"screen-share-stop","share":"s2","rev":0}`)
	drainRaw(host)
	if got := sync(); got != "" {
		t.Fatal("old share replayed", got)
	}
	send(replacement, start)
	drainRaw(host)
	s.admitMu.Lock()
	s.grants[room] = router.MediaPolicy{HostPID: 1, InteractionPaused: true}
	s.revokeInkLocked(room)
	s.grants[room] = router.MediaPolicy{HostPID: 1}
	s.admitMu.Unlock()
	if got := drainRaw(host); !strings.Contains(got, "screen-share-stop") {
		t.Fatal("share did not close on revoked permission", got)
	}
	if got := sync(); got != "" {
		t.Fatal("old share replayed after permission restored", got)
	}
}

func TestInkRejectsAmbiguousAndOutOfBounds(t *testing.T) {
	for _, raw := range []string{
		`{"type":"anno-clear","share":"s1","rev":0,"Type":"anno-start"}`,
		`{"type":"anno-focus","share":"s1","rev":0,"x":0.9,"y":0.4,"h":0.2,"w":0.4}`,
		`{"type":"anno-start","share":"s1","rev":0,"id":"a","color":"blue","source":"sfu"}`,
		`{"type":"anno-feedback","share":"s1","rev":0,"width":-1,"height":0}`,
		`{"type":"anno-points","share":"s1","rev":0,"id":"a","points":[[2.1,0.2]]}`,
	} {
		if _, ok := parseInk([]byte(raw)); ok {
			t.Fatal(raw)
		}
	}
}
