package sfu

import (
	"sync"
	"testing"
	"time"

	"github.com/txhy/sfu/internal/config"
	"github.com/txhy/sfu/internal/peer"
)

func testServer(t *testing.T) *Server {
	t.Helper()
	cfg := config.DefaultConfig()
	cfg.Admission.UseMemory = true
	server := NewServer(cfg)
	t.Cleanup(func() { server.Close() })
	return server
}

func testPeer(t *testing.T, id, room, name string) *peer.Peer {
	t.Helper()
	p, err := peer.NewPeer(id, room, name, &config.DefaultConfig().WebRTC, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { p.Close() })
	return p
}

func TestOldGenerationCannotReturnAfterTheNewerDisconnects(t *testing.T) {
	server := testServer(t)
	const roomID = "floor"
	const pid int64 = 7
	first := testPeer(t, "peer-old", roomID, "old")
	second := testPeer(t, "peer-new", roomID, "new")
	if _, _, err := server.admit(roomID, pid, 1, first, nil, nil); err != nil {
		t.Fatal(err)
	}
	if _, _, err := server.admit(roomID, pid, 2, second, nil, nil); err != nil {
		t.Fatal(err)
	}
	server.detach(second.ID, roomID, pid, 2)
	if _, _, err := server.admit(roomID, pid, 1, first, nil, nil); err == nil {
		t.Fatal("generation 1 was admitted after generation 2 disconnected")
	}
	third := testPeer(t, "peer-third", roomID, "third")
	if _, _, err := server.admit(roomID, pid, 3, third, nil, nil); err != nil {
		t.Fatal(err)
	}
}

func TestRevokeDoesNotDropANewerGeneration(t *testing.T) {
	server := testServer(t)
	const roomID = "drop-floor"
	const pid int64 = 9
	first := testPeer(t, "peer-1", roomID, "one")
	second := testPeer(t, "peer-2", roomID, "two")
	if _, _, err := server.admit(roomID, pid, 1, first, nil, nil); err != nil {
		t.Fatal(err)
	}
	if _, _, err := server.admit(roomID, pid, 2, second, nil, nil); err != nil {
		t.Fatal(err)
	}
	conns, _, ids := server.revokeParticipant(roomID, pid, 1)
	if len(ids) != 0 || len(conns) != 0 {
		t.Fatalf("revoke of gen 1 dropped the gen 2 socket: %v", ids)
	}
	server.admitMu.Lock()
	live := server.byPID[pidKey(roomID, pid)]
	server.admitMu.Unlock()
	if live == nil || live.gen != 2 {
		t.Fatalf("live generation = %v, want 2", live)
	}
}

func TestParallelAdmitKeepsTheHigherGeneration(t *testing.T) {
	server := testServer(t)
	const roomID = "race-floor"
	const pid int64 = 11
	low := testPeer(t, "peer-low", roomID, "low")
	high := testPeer(t, "peer-high", roomID, "high")
	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		_, _, _ = server.admit(roomID, pid, 1, low, nil, nil)
	}()
	go func() {
		defer wg.Done()
		_, _, _ = server.admit(roomID, pid, 4, high, nil, nil)
	}()
	wg.Wait()
	server.admitMu.Lock()
	live := server.byPID[pidKey(roomID, pid)]
	server.admitMu.Unlock()
	if live == nil || live.gen != 4 {
		t.Fatalf("live generation = %v, want 4", live)
	}
	server.detach(live.id, roomID, pid, live.gen)
	again := testPeer(t, "peer-again", roomID, "again")
	if _, _, err := server.admit(roomID, pid, 1, again, nil, nil); err == nil {
		t.Fatal("a lower generation joined after the race")
	}
}

func TestEndedRoomFloorsAreSweptAndLiveRoomsAreKept(t *testing.T) {
	server := testServer(t)
	live := testPeer(t, "peer-live", "still-open", "live")
	if _, _, err := server.admit("still-open", 1, 4, live, nil, nil); err != nil {
		t.Fatal(err)
	}
	old := testPeer(t, "peer-oldroom", "already-ended", "old")
	if _, _, err := server.admit("already-ended", 2, 1, old, nil, nil); err != nil {
		t.Fatal(err)
	}
	server.admitMu.Lock()
	server.endedAt["already-ended"] = time.Now().Add(-tombstoneGrace - time.Second)
	server.endedAt["fresh-end"] = time.Now()
	server.raiseSeen("fresh-end", 8, 3)
	server.sweepLocked(time.Now())
	if _, ok := server.endedAt["already-ended"]; ok {
		t.Fatal("expired tombstone was kept")
	}
	if _, ok := server.seen["already-ended"]; ok {
		t.Fatal("expired generation floor was kept")
	}
	if _, ok := server.endedAt["fresh-end"]; !ok || server.seen["fresh-end"][8] != 3 {
		t.Fatal("a fresh tombstone was swept")
	}
	if server.seen["still-open"][1] != 4 {
		t.Fatal("an open room lost its generation floor")
	}
	server.admitMu.Unlock()
	late := testPeer(t, "peer-late", "already-ended", "late")
	if _, _, err := server.admit("already-ended", 2, 9, late, nil, nil); err != nil {
		t.Fatal("a swept room rejected a new generation")
	}
}
