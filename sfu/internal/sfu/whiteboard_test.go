package sfu

import (
	"strings"
	"testing"
)

func TestBoardCurrentMembersAndSnapshot(t *testing.T) {
	server := testServer(t)
	a := admitChat(t, server, "paper", 11, 1, "peer-a", "甲")
	b := admitChat(t, server, "paper", 12, 1, "peer-b", "乙")
	other := admitChat(t, server, "other", 11, 1, "outside", "丙")
	rm, err := server.rooms.GetRoom("paper")
	if err != nil {
		t.Fatal(err)
	}
	server.handleBoard(a, rm, []byte(`{"op":"preview","points":[0,1,1200,750],"size":4,"color":"#2563eb","owner":12}`))
	if got := drainRaw(b); !strings.Contains(got, `"owner":11`) || rm.Board.Revision != 0 || len(rm.Board.Items) != 0 {
		t.Fatal("preview must be transient", got)
	}
	server.handleBoard(a, rm, []byte(`{"op":"add","points":[0,1,1200,750],"size":4,"color":"#2563eb","owner":12,"id":77}`))
	server.handleBoard(b, rm, []byte(`{"op":"add","x":10,"y":55,"text":"讨论","color":"#123456","size":32}`))
	if len(rm.Board.Items) != 2 || rm.Board.Items[0].Owner != 11 || rm.Board.Items[0].ID != 1 ||
		rm.Board.Items[1].Owner != 12 || rm.Board.Revision != 2 {
		t.Fatal("server identity and order", rm.Board)
	}
	if got := drainRaw(a); got != drainRaw(b) || !strings.Contains(got, "讨论") || strings.Contains(drainRaw(other), "board") {
		t.Fatal("incorrect recipients", got)
	}
	server.handleBoard(a, rm, []byte(`{"op":"edit","id":2,"text":"替换","color":"#123456","size":32}`))
	server.handleBoard(b, rm, []byte(`{"op":"remove","id":1}`))
	if rm.Board.Revision != 2 || !strings.Contains(drainRaw(a), "missing") || !strings.Contains(drainRaw(b), "missing") {
		t.Fatal("a member changed another member's work")
	}
	server.handleBoard(b, rm, []byte(`{"op":"edit","id":2,"text":"结果","color":"#ffffff","size":48}`))
	b2 := admitChat(t, server, "paper", 12, 2, "peer-b2", "乙")
	server.handleBoard(b, rm, []byte(`{"op":"clear"}`))
	server.handleBoard(b2, rm, []byte(`{"op":"sync"}`))
	if got := drainRaw(b2); !strings.Contains(got, "结果") || !strings.Contains(got, `"revision":3`) || !strings.Contains(got, `"size":48`) {
		t.Fatal("snapshot after peer replacement", got)
	}
	server.handleBoard(b2, rm, []byte(`{"op":"remove","id":2}`))
	if len(rm.Board.Items) != 1 || rm.Board.Items[0].ID != 1 {
		t.Fatal("undo", rm.Board)
	}
	server.handleBoard(a, rm, []byte(`{"op":"clear"}`))
	if len(rm.Board.Items) != 0 || rm.Board.Revision != 5 {
		t.Fatal("clear", rm.Board)
	}
}

func TestBoardOnlyAcceptsBoundedItems(t *testing.T) {
	for _, raw := range []string{
		`{"op":"sync","points":"x"}`,
		`{"op":"add","points":[2,9,12],"size":4,"color":"#2563eb"}`,
		`{"op":"add","points":[1201,7],"size":4,"color":"#2563eb"}`,
		`{"op":"add","points":[1,751],"size":4,"color":"#2563eb"}`,
		`{"op":"add","text":"word","size":999,"color":"#2563eb"}`,
		`{"op":"add","text":"word","size":32,"color":"url(foo)"}`,
		`{"op":"add","text":"` + strings.Repeat("多", 241) + `","size":32,"color":"#2563eb"}`,
		`{"op":"add","text":"  ","size":32,"color":"#2563eb"}`,
		`{"op":"meeting-ended"}`,
	} {
		if _, _, ok := parseBoard([]byte(raw)); ok {
			t.Errorf("accepted %s", raw)
		}
	}
}
