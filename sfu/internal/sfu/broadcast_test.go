package sfu

import (
	"strings"
	"testing"
)

func TestCanonicalBroadcastRejectsTheMeetingEndedAlias(t *testing.T) {
	rejected := []string{
		`{"type":"meeting-ended","Type":"chat"}`,
		`{"Type":"chat","type":"meeting-ended"}`,
		`{"type":"chat","type":"meeting-ended"}`,
		`{"TYPE":"mute"}`,
		`{"type":"mute","source":"sfu"}`,
		`{"type":"meeting-ended"}`,
		`{"type":"floor-state","source":"sfu"}`,
		`{"type":"anno-bogus"}`,
		`{"type":"chat","message":"ok","extra":1}`,
		`["type","chat"]`,
		`{"type":"chat"}{"type":"mute"}`,
	}
	for _, payload := range rejected {
		if _, err := canonicalMemberBroadcast([]byte(payload)); err == nil {
			t.Fatalf("accepted %s", payload)
		}
	}
}

func TestCanonicalBroadcastKeepsLegalMemberMessages(t *testing.T) {
	chat, err := canonicalMemberBroadcast([]byte(`{"message":"hi","type":"chat","text":"hello"}`))
	if err != nil {
		t.Fatal(err)
	}
	text := string(chat)
	if !strings.Contains(text, `"type":"chat"`) || !strings.Contains(text, `"message":"hi"`) || !strings.Contains(text, `"text":"hello"`) {
		t.Fatalf("chat = %s", text)
	}
	if strings.Contains(text, "Type") {
		t.Fatalf("chat kept an alias: %s", text)
	}
	mute, err := canonicalMemberBroadcast([]byte(`{"type":"mute"}`))
	if err != nil || string(mute) != `{"type":"mute"}` {
		t.Fatalf("mute = %s (%v)", mute, err)
	}
	points, err := canonicalMemberBroadcast([]byte(`{"type":"anno-points","id":"stroke-1","points":[[0.1,0.2]]}`))
	if err != nil || !strings.Contains(string(points), `"id":"stroke-1"`) {
		t.Fatalf("points = %s (%v)", points, err)
	}
	ended := serverMeetingEnded()
	if ended.Type != "meeting-ended" || ended.Source != "sfu" {
		t.Fatalf("server payload = %+v", ended)
	}
}
