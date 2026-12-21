package sfu

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/pion/webrtc/v4"
	"github.com/txhy/sfu/internal/router"
)

func TestCatchupIsBoundToAbsentSeatAndPublicOnly(t *testing.T) {
	s := testServer(t)
	a := admitChat(t, s, "paper", 11, 1, "one", "甲")
	b := admitChat(t, s, "paper", 12, 1, "two", "乙")
	admitChat(t, s, "paper", 13, 1, "three", "丙")
	send := func(i int) {
		s.handleChat(a, mustChat(t, map[string]any{"v": 1, "scope": "room", "clientMessageId": fmt.Sprintf("public-id-%04d", i), "text": fmt.Sprintf("public-%d", i)}))
	}
	send(0)
	s.detach("two", "paper", 12, 1)
	for i := 1; i <= 5; i++ {
		send(i)
	}
	s.handleChat(a, mustChat(t, map[string]any{"v": 1, "scope": "direct", "recipientParticipantId": 13, "clientMessageId": "direct-msg-01", "text": "private"}))
	admitChat(t, s, "paper", 14, 1, "four", "丁")
	missed := s.resumeRoomLocked(b, time.Now(), true)
	if missed.Gap || len(missed.Messages) != 5 {
		t.Fatalf("catchup = %+v", missed)
	}
	for i, msg := range missed.Messages {
		if !strings.Contains(string(msg), fmt.Sprintf("public-%d", i+1)) || strings.Contains(string(msg), "private") {
			t.Fatal("wrong scope/order")
		}
	}
	if len(s.resumeRoomLocked(b, time.Now(), true).Messages) > 0 {
		t.Fatal("replayed twice")
	}
	now := time.Now()
	h := s.history["paper"]
	h.depart(12, now)
	for i := 6; i < 72; i++ {
		s.rememberPublicLocked(a, []byte(`{"type":"chat","data":{"scope":"room","text":"fill"}}`), time.Now())
	}
	limited := s.resumeRoomLocked(b, time.Now(), true)
	if !limited.Gap || len(limited.Messages) != 64 {
		t.Fatal("cache overflow not signaled")
	}
	h.depart(12, now)
	send(72)
	expired := s.resumeRoomLocked(b, now.Add(61*time.Second), true)
	if !expired.Gap || len(expired.Messages) > 0 {
		t.Fatal("cache not expired")
	}
}

func TestPauseInteractionProtectsPublicChatAndMedia(t *testing.T) {
	s := testServer(t)
	a := admitChat(t, s, "paper", 11, 1, "one", "甲")
	b := admitChat(t, s, "paper", 12, 1, "two", "乙")
	policy := router.MediaPolicy{HostPID: 11, InteractionPaused: true, Set: true, AudioGen: 3, ScreenGen: 3}
	s.grants["paper"] = policy
	for _, kind := range []webrtc.RTPCodecType{webrtc.RTPCodecTypeAudio, webrtc.RTPCodecTypeVideo} {
		if !policy.Allows(kind, 11) || policy.Allows(kind, 12) {
			t.Fatal("bad paused policy")
		}
	}
	if _, stale, _ := router.Accept(policy, router.MediaPolicy{AudioGen: 3, ScreenGen: 3}); !stale {
		t.Fatal("equal generation revoked pause")
	}
	s.handleChat(b, mustChat(t, map[string]any{"v": 1, "scope": "room", "clientMessageId": "public-msg-001", "text": "blocked"}))
	if strings.Contains(drainRaw(a), "blocked") {
		t.Fatal("public leaked during pause")
	}
	s.handleChat(b, mustChat(t, map[string]any{"v": 1, "scope": "direct", "recipientParticipantId": 11, "clientMessageId": "direct-msg-01", "text": "private"}))
	if !strings.Contains(drainRaw(a), "private") {
		t.Fatal("direct chat blocked")
	}
}

func TestCatchupExpiresMessagesSeparatelyFromSeat(t *testing.T) {
	s := testServer(t)
	a := admitChat(t, s, "review", 1, 1, "host", "主持")
	b := admitChat(t, s, "review", 2, 1, "guest", "听众")
	s.detach("guest", "review", 2, 1)
	start := time.Now()
	public := func(offset time.Duration, text string) {
		body := fmt.Sprintf(`{"type":"chat","data":{"scope":"room","text":"%s"}}`, text)
		s.rememberPublicLocked(a, []byte(body), start.Add(offset))
	}
	public(time.Second, "expired")
	s.sweepLocked(start.Add(62 * time.Second))
	if len(s.history["review"].items) != 0 {
		t.Fatal("expired content survived sweep")
	}
	public(64*time.Second, "recent")
	missed := s.resumeRoomLocked(b, start.Add(65*time.Second), true)
	if !missed.Tracked || !missed.Gap || len(missed.Messages) != 1 || !strings.Contains(string(missed.Messages[0]), "recent") {
		t.Fatal("a still-valid message was lost along with the expired one")
	}
	if len(s.history["review"].items) != 0 {
		t.Fatal("no remaining recipients")
	}
	s.history["review"].depart(2, start)
	public(119*time.Second, "near-end")
	late := s.resumeRoomLocked(b, start.Add(121*time.Second), true)
	if late.Tracked || !late.Gap || len(late.Messages) != 0 {
		t.Fatal("absence tracking should be bounded")
	}
}

func TestRevokeDetachedSeatDropsItsReplayWindow(t *testing.T) {
	s := testServer(t)
	a := admitChat(t, s, "review", 1, 1, "host", "主持")
	b := admitChat(t, s, "review", 2, 2, "guest", "听众")
	s.detach("guest", "review", 2, 2)
	s.rememberPublicLocked(a, []byte(`{"type":"chat","data":{"scope":"room","text":"pending"}}`), time.Now())
	s.revokeParticipant("review", 2, 1)
	if len(s.history["review"].items) != 1 {
		t.Fatal("stale revoke changed newer generation")
	}
	s.revokeParticipant("review", 2, 2)
	if len(s.history["review"].items) != 0 {
		t.Fatal("last recipient revoked but contents retained")
	}
	if result := s.resumeRoomLocked(b, time.Now(), true); result.Tracked || len(result.Messages) > 0 {
		t.Fatal("replay after revoke")
	}
}
