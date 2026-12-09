package sfu

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/txhy/sfu/internal/peer"
)

func admitChat(t *testing.T, server *Server, room string, pid, gen int64, id, name string) *peer.Peer {
	t.Helper()
	p := testPeer(t, id, room, name)
	p.ParticipantID = pid
	if _, _, err := server.admit(room, pid, gen, p, nil, nil); err != nil {
		t.Fatal(err)
	}
	return p
}

func mustChat(t *testing.T, fields map[string]any) json.RawMessage {
	t.Helper()
	raw, err := json.Marshal(fields)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func drainRaw(p *peer.Peer) string {
	var parts []string
	for {
		select {
		case raw := <-p.SendChan():
			parts = append(parts, string(raw))
		default:
			return strings.Join(parts, "\n")
		}
	}
}

func countID(raw, id string) int {
	return strings.Count(raw, id)
}

func TestDirectChatReachesOnlyTheCurrentConnection(t *testing.T) {
	server := testServer(t)
	a := admitChat(t, server, "room-1", 1, 1, "peer-a", "甲")
	b1 := admitChat(t, server, "room-1", 2, 1, "peer-b1", "乙")
	b2 := admitChat(t, server, "room-1", 2, 2, "peer-b2", "乙")
	c := admitChat(t, server, "room-1", 3, 1, "peer-c", "丙")
	other := admitChat(t, server, "room-2", 2, 1, "peer-other", "乙")

	server.handleChat(a, mustChat(t, map[string]any{
		"v": 1, "scope": "direct", "recipientParticipantId": 2,
		"clientMessageId": "direct-msg-01", "text": "只给乙😀",
	}))

	sender := drainRaw(a)
	oldConn := drainRaw(b1)
	current := drainRaw(b2)
	outsider := drainRaw(c)
	otherRoom := drainRaw(other)
	if !strings.Contains(sender, `"status":"accepted"`) {
		t.Fatalf("sender result = %s", sender)
	}
	if strings.Contains(sender, "只给乙") {
		t.Fatalf("accepted result echoed the body: %s", sender)
	}
	if strings.Contains(oldConn, "只给乙") || strings.Contains(oldConn, "direct-msg-01") {
		t.Fatalf("old connection received the private message: %s", oldConn)
	}
	if !strings.Contains(current, "只给乙😀") || !strings.Contains(current, `"senderParticipantId":1`) || !strings.Contains(current, `"senderName":"甲"`) {
		t.Fatalf("current connection = %s", current)
	}
	if strings.Contains(outsider, "只给乙") || strings.Contains(outsider, "direct-msg-01") {
		t.Fatalf("third client received private chat: %s", outsider)
	}
	if strings.Contains(otherRoom, "只给乙") || strings.Contains(otherRoom, "direct-msg-01") {
		t.Fatalf("same participant in another room received it: %s", otherRoom)
	}
}

func TestRoomChatReachesOtherCurrentPeersAndLegacyBroadcastStaysPublic(t *testing.T) {
	server := testServer(t)
	a := admitChat(t, server, "room-1", 1, 1, "peer-a", "甲")
	b := admitChat(t, server, "room-1", 2, 1, "peer-b", "乙")
	c := admitChat(t, server, "room-1", 3, 1, "peer-c", "丙")
	server.handleChat(a, mustChat(t, map[string]any{
		"v": 1, "scope": "room", "clientMessageId": "room-msg-0001", "text": "大家好",
	}))
	if !strings.Contains(drainRaw(b), "大家好") || !strings.Contains(drainRaw(c), "大家好") {
		t.Fatal("room chat did not reach both other peers")
	}
	if strings.Contains(drainRaw(a), "大家好") {
		t.Fatal("sender was given the room body again")
	}

	rm, err := server.rooms.GetRoom("room-1")
	if err != nil {
		t.Fatal(err)
	}
	server.handleBroadcast(a, rm, json.RawMessage(`{"type":"chat","text":"旧公开","message":"旧公开"}`))
	bRaw := drainRaw(b)
	cRaw := drainRaw(c)
	if !strings.Contains(bRaw, "旧公开") || !strings.Contains(cRaw, "旧公开") {
		t.Fatalf("legacy broadcast diverged: %s | %s", bRaw, cRaw)
	}
	if _, err := canonicalMemberBroadcast([]byte(`{"type":"chat","text":"x","scope":"direct","recipientParticipantId":2}`)); err == nil {
		t.Fatal("private fields were accepted on the public broadcast")
	}
}

func TestChatRejectsSpoofedSenderAndDoesNotDeliverIt(t *testing.T) {
	server := testServer(t)
	a := admitChat(t, server, "room-1", 1, 1, "peer-a", "甲")
	b := admitChat(t, server, "room-1", 2, 1, "peer-b", "乙")
	server.handleChat(a, mustChat(t, map[string]any{
		"v": 1, "scope": "direct", "recipientParticipantId": 2,
		"clientMessageId": "spoof-msg-01", "text": "假身份", "senderParticipantId": 99,
	}))
	if got := drainRaw(b); strings.Contains(got, "假身份") || strings.Contains(got, "spoof-msg-01") {
		t.Fatal("spoofed sender was delivered")
	}
	if got := drainRaw(a); !strings.Contains(got, "chat rejected") && !strings.Contains(got, `"status":"rejected"`) {
		t.Fatal("sender was not told the message was rejected")
	}
	server.handleChat(a, mustChat(t, map[string]any{
		"v": 1, "scope": "direct", "recipientParticipantId": 2,
		"clientMessageId": "real-msg-0001", "text": "真身份",
	}))
	if got := drainRaw(b); !strings.Contains(got, "真身份") || !strings.Contains(got, `"senderParticipantId":1`) || strings.Contains(got, `"senderParticipantId":99`) {
		t.Fatalf("legal message was not attributed to the admitted participant: %s", got)
	}
}

func TestQueueFullAndMissingRecipientAreDistinctFailures(t *testing.T) {
	server := testServer(t)
	a := admitChat(t, server, "room-1", 1, 1, "peer-a", "甲")
	b := admitChat(t, server, "room-1", 2, 1, "peer-b", "乙")
	for i := 0; i < 256; i++ {
		if err := b.TrySendRaw([]byte(`{"type":"filler"}`)); err != nil {
			t.Fatal(err)
		}
	}
	server.handleChat(a, mustChat(t, map[string]any{
		"v": 1, "scope": "direct", "recipientParticipantId": 2,
		"clientMessageId": "full-msg-0001", "text": "挤不进去",
	}))
	if !strings.Contains(drainRaw(a), `"status":"queue_full"`) {
		t.Fatal("queue full was not reported")
	}
	queued := drainRaw(b)
	if strings.Contains(queued, "挤不进去") || strings.Count(queued, "filler") != 256 {
		t.Fatalf("full queue changed: fillers=%d body=%v", strings.Count(queued, "filler"), strings.Contains(queued, "挤不进去"))
	}

	server.handleChat(a, mustChat(t, map[string]any{
		"v": 1, "scope": "direct", "recipientParticipantId": 44,
		"clientMessageId": "left-msg-0001", "text": "人不在",
	}))
	left := drainRaw(a)
	if !strings.Contains(left, `"status":"recipient_left"`) || strings.Contains(left, "人不在") {
		t.Fatalf("recipient left = %s", left)
	}
}

func TestAcceptedRetryDoesNotDeliverTwice(t *testing.T) {
	server := testServer(t)
	a := admitChat(t, server, "room-1", 1, 1, "peer-a", "甲")
	b := admitChat(t, server, "room-1", 2, 1, "peer-b", "乙")
	body := mustChat(t, map[string]any{
		"v": 1, "scope": "direct", "recipientParticipantId": 2,
		"clientMessageId": "retry-msg-01", "text": "一次",
	})
	server.handleChat(a, body)
	drainRaw(a)
	first := drainRaw(b)
	server.handleChat(a, body)
	second := drainRaw(b)
	if countID(first, "retry-msg-01") != 1 || countID(second, "retry-msg-01") != 0 {
		t.Fatalf("first=%s second=%s", first, second)
	}
	if !strings.Contains(drainRaw(a), `"status":"accepted"`) {
		t.Fatal("duplicate retry was not accepted without a new delivery")
	}
}

func TestChatRetryReplaysReceiptAfterSenderReconnects(t *testing.T) {
	server := testServer(t)
	a := admitChat(t, server, "room-1", 1, 1, "peer-a", "甲")
	b := admitChat(t, server, "room-1", 2, 1, "peer-b", "乙")
	body := mustChat(t, map[string]any{
		"v": 1, "scope": "direct", "recipientParticipantId": 2,
		"clientMessageId": "receipt-retry", "text": "一次",
	})
	server.handleChat(a, body)
	drainRaw(b)
	server.handleChatAck(b, mustChat(t, map[string]any{
		"v": 1, "clientMessageId": "receipt-retry", "senderParticipantId": 1,
	}))
	a2 := admitChat(t, server, "room-1", 1, 2, "peer-a2", "甲")
	server.handleChat(a2, body)
	if got := drainRaw(a2); !strings.Contains(got, `"type":"chat-receipt"`) || !strings.Contains(got, `"status":"received"`) {
		t.Fatalf("retry did not replay the receipt: %s", got)
	}
	if got := drainRaw(b); strings.Contains(got, "receipt-retry") {
		t.Fatalf("retry delivered the body again: %s", got)
	}
}

func TestChatRejectsInvalidTextWithAResultForItsMessageID(t *testing.T) {
	server := testServer(t)
	a := admitChat(t, server, "room-1", 1, 1, "peer-a", "甲")
	server.handleChat(a, mustChat(t, map[string]any{
		"v": 1, "scope": "room", "clientMessageId": "invalid-text", "text": "x\u202Ey",
	}))
	if got := drainRaw(a); !strings.Contains(got, `"status":"rejected"`) || !strings.Contains(got, "invalid-text") {
		t.Fatalf("invalid text did not receive a correlated result: %s", got)
	}
}

func TestOldGenerationCannotSendAndReceiptFollowsTheNewSenderConnection(t *testing.T) {
	server := testServer(t)
	old := admitChat(t, server, "room-1", 1, 1, "peer-old", "甲")
	b := admitChat(t, server, "room-1", 2, 1, "peer-b", "乙")
	a := admitChat(t, server, "room-1", 1, 2, "peer-new", "甲")
	server.handleChat(old, mustChat(t, map[string]any{
		"v": 1, "scope": "direct", "recipientParticipantId": 2,
		"clientMessageId": "stale-msg-01", "text": "旧连接",
	}))
	if strings.Contains(drainRaw(b), "旧连接") {
		t.Fatal("a replaced sender still delivered")
	}
	if !strings.Contains(drainRaw(old), `"status":"superseded"`) {
		t.Fatal("old sender was not told the connection was replaced")
	}
	drainRaw(a)

	c := admitChat(t, server, "room-1", 3, 1, "peer-c", "丙")
	server.handleChat(a, mustChat(t, map[string]any{
		"v": 1, "scope": "direct", "recipientParticipantId": 2,
		"clientMessageId": "ack-msg-0001", "text": "请回执",
	}))
	drainRaw(a)
	drainRaw(b)
	server.handleChatAck(c, mustChat(t, map[string]any{
		"v": 1, "clientMessageId": "ack-msg-0001", "senderParticipantId": 1,
	}))
	if strings.Contains(drainRaw(a), `"status":"received"`) {
		t.Fatal("a bystander ack became a receipt")
	}
	server.handleChatAck(b, mustChat(t, map[string]any{
		"v": 1, "clientMessageId": "ack-msg-0001", "senderParticipantId": 1,
	}))
	if !strings.Contains(drainRaw(a), `"status":"received"`) {
		t.Fatal("recipient ack did not become a receipt")
	}

	a2 := admitChat(t, server, "room-1", 1, 3, "peer-newer", "甲")
	server.handleChatAck(b, mustChat(t, map[string]any{
		"v": 1, "clientMessageId": "ack-msg-0001", "senderParticipantId": 1,
	}))
	if strings.Contains(drainRaw(a), `"received"`) {
		t.Fatal("receipt was sent to the replaced sender connection")
	}
	if !strings.Contains(drainRaw(a2), `"status":"received"`) {
		t.Fatal("receipt did not follow the sender's current connection")
	}
}

func TestChatRateLimitDropsTheExtraMessage(t *testing.T) {
	server := testServer(t)
	a := admitChat(t, server, "room-1", 1, 1, "peer-a", "甲")
	b := admitChat(t, server, "room-1", 2, 1, "peer-b", "乙")
	for i := 0; i < 20; i++ {
		server.handleChat(a, mustChat(t, map[string]any{
			"v": 1, "scope": "room",
			"clientMessageId": "rate-msg-" + strings.Repeat("a", 4) + string(rune('A'+i)),
			"text":            "速率",
		}))
	}
	if strings.Count(drainRaw(b), `"text":"速率"`) != 20 {
		t.Fatal("rate window did not allow the first twenty")
	}
	drainRaw(a)
	server.handleChat(a, mustChat(t, map[string]any{
		"v": 1, "scope": "room", "clientMessageId": "rate-msg-overflow", "text": "第二十一",
	}))
	if strings.Contains(drainRaw(b), "第二十一") {
		t.Fatal("message past the rate limit was delivered")
	}
	if !strings.Contains(drainRaw(a), `"status":"rate_limited"`) {
		t.Fatal("sender was not told the rate limit")
	}
}
