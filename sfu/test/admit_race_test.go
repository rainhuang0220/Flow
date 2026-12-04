package test

import (
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/txhy/sfu/internal/admission"
	"github.com/txhy/sfu/internal/config"
)

func TestVerifiedTicketDoesNotRecreateEndedRoom(t *testing.T) {
	server, httpSrv, _ := startSFU(t, config.DefaultConfig())
	const roomID = "race-room"
	server.SetBeforeAdmit(func() {
		req, err := http.NewRequest(http.MethodPost, httpSrv.URL+"/internal/rooms/"+roomID+"/close", nil)
		if err != nil {
			t.Errorf("close request: %v", err)
			return
		}
		req.Header.Set("X-Flow-Internal", "test-internal-token-do-not-use")
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Errorf("close: %v", err)
			return
		}
		res.Body.Close()
		if res.StatusCode != http.StatusOK {
			t.Errorf("close status = %d", res.StatusCode)
		}
	})

	ws := dialTicket(t, httpSrv.URL, roomID, "ada", 7, "10000000000000000000000000000001")
	defer ws.Close()
	_ = ws.SetReadDeadline(time.Now().Add(3 * time.Second))
	if _, _, err := ws.ReadMessage(); err == nil {
		t.Fatal("ended room sent a joined payload")
	}
	if _, err := server.GetRoomManager().GetRoom(roomID); err == nil {
		t.Fatal("a ticket verified before end recreated the room")
	}
}

func TestSecondSocketReplacesTheFirst(t *testing.T) {
	server, httpSrv, _ := startSFU(t, config.DefaultConfig())
	const roomID = "one-seat"
	first := dialTicket(t, httpSrv.URL, roomID, "ada", 7, "20000000000000000000000000000001")
	defer first.Close()
	if !readJoined(t, first) {
		t.Fatal("first socket did not join")
	}
	second := dialTicket(t, httpSrv.URL, roomID, "ada", 7, "20000000000000000000000000000002")
	defer second.Close()
	if !readJoined(t, second) {
		t.Fatal("second socket did not join")
	}
	rm, err := server.GetRoomManager().GetRoom(roomID)
	if err != nil {
		t.Fatal(err)
	}
	if got := rm.GetParticipantCount(); got != 1 {
		t.Fatalf("peers = %d, want 1", got)
	}
}

func dialTicket(t *testing.T, httpURL, room, name string, pid int64, jti string) *websocket.Conn {
	t.Helper()
	ticket, err := admission.Sign(testAdmissionSecret, admission.Claims{
		Exp:  time.Now().Add(time.Minute).Unix(),
		JTI:  jti,
		Name: name,
		PID:  pid,
		Room: room,
		UID:  pid,
	})
	if err != nil {
		t.Fatal(err)
	}
	wsURL := "ws" + strings.TrimPrefix(httpURL, "http") + "/ws?ticket=" + url.QueryEscape(ticket)
	conn, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	return conn
}

func readJoined(t *testing.T, conn *websocket.Conn) bool {
	t.Helper()
	_ = conn.SetReadDeadline(time.Now().Add(3 * time.Second))
	for i := 0; i < 5; i++ {
		_, payload, err := conn.ReadMessage()
		if err != nil {
			t.Fatalf("read: %v", err)
		}
		if strings.Contains(string(payload), `"joined"`) {
			return true
		}
	}
	return false
}

func TestDropPeerKeepsANewerGeneration(t *testing.T) {
	server, httpSrv, _ := startSFU(t, config.DefaultConfig())
	const roomID = "drop-room"
	first := dialTicket(t, httpSrv.URL, roomID, "ada", 9, "30000000000000000000000000000001")
	defer first.Close()
	if !readJoined(t, first) {
		t.Fatal("first socket did not join")
	}
	second := dialTicket(t, httpSrv.URL, roomID, "ada", 9, "30000000000000000000000000000002")
	defer second.Close()
	if !readJoined(t, second) {
		t.Fatal("second socket did not join")
	}
	req, err := http.NewRequest(http.MethodPost, httpSrv.URL+"/internal/peers/drop", strings.NewReader(fmt.Sprintf(`{"room":"%s","pid":9,"gen":1}`, roomID)))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Flow-Internal", "test-internal-token-do-not-use")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("drop status = %d", res.StatusCode)
	}
	rm, err := server.GetRoomManager().GetRoom(roomID)
	if err != nil {
		t.Fatal(err)
	}
	if got := rm.GetParticipantCount(); got != 1 {
		t.Fatalf("dropping gen 1 removed the gen 2 peer, count = %d", got)
	}
}
