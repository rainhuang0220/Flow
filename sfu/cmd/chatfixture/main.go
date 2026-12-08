// Command chatfixture is the old-protocol socket used by the chat browser test.
// It admits nothing and does not speak the versioned chat messages. A private
// chat sent here is rejected. A public broadcast is only logged, never fanned
// out, because this process has no room.
package main

import (
	"bytes"
	"flag"
	"log"
	"net/http"

	"github.com/gorilla/websocket"
)

func main() {
	addr := flag.String("addr", "127.0.0.1:9012", "loopback address")
	flag.Parse()
	upgrader := websocket.Upgrader{
		CheckOrigin: func(r *http.Request) bool {
			host := r.Host
			return host == "" || bytes.Contains([]byte(r.Header.Get("Origin")), []byte("127.0.0.1")) || bytes.Contains([]byte(r.Header.Get("Origin")), []byte("localhost"))
		},
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/ws", func(w http.ResponseWriter, r *http.Request) {
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			log.Printf("upgrade failed")
			return
		}
		defer conn.Close()
		joined := []byte(`{"type":"joined","data":{"peer_id":"peer-old","room_id":"123456789","participants":[]}}`)
		if err := conn.WriteMessage(websocket.TextMessage, joined); err != nil {
			return
		}
		log.Printf("old protocol joined")
		for {
			_, raw, err := conn.ReadMessage()
			if err != nil {
				return
			}
			if bytes.Contains(raw, []byte(`"type":"broadcast"`)) {
				log.Printf("old protocol saw broadcast bytes=%d", len(raw))
			}
			if bytes.Contains(raw, []byte(`"type":"chat"`)) {
				log.Printf("old protocol rejected chat bytes=%d", len(raw))
				_ = conn.WriteMessage(websocket.TextMessage, []byte(`{"type":"error","data":{"message":"unknown message type: chat"}}`))
			}
		}
	})
	log.Printf("old protocol fixture listening on %s", *addr)
	if err := http.ListenAndServe(*addr, mux); err != nil {
		log.Fatal(err)
	}
}
