package main

import (
	"encoding/json"
	"fmt"
	"time"

	"github.com/gorilla/websocket"
	"github.com/pion/webrtc/v4"
)

func joinJanus(peers []*endpoint) {
	dialer := websocket.Dialer{Subprotocols: []string{"janus-protocol"}, HandshakeTimeout: 3 * time.Second}
	ws, _, e := dialer.Dial("ws://127.0.0.1:8188/", nil)
	must(e)
	var session any
	seq := 0
	call := func(kind string, req obj) obj {
		seq++
		tx := fmt.Sprintf("bench%d", seq)
		req["janus"] = kind
		req["transaction"] = tx
		if session != nil {
			req["session_id"] = session
		}
		data, err := json.Marshal(req)
		must(err)
		must(ws.WriteMessage(websocket.TextMessage, data))
		must(ws.SetReadDeadline(time.Now().Add(4 * time.Second)))
		for {
			var resp obj
			must(ws.ReadJSON(&resp))
			if resp["janus"] == "error" {
				panic(fmt.Sprint(resp["error"]))
			}
			if resp["transaction"] != tx || resp["janus"] == "ack" {
				continue
			}
			if plugin, ok := resp["plugindata"].(obj); ok {
				if why := plugin["data"].(obj)["error"]; why != nil {
					panic(why)
				}
			}
			return resp
		}
	}
	session = call("create", obj{})["data"].(obj)["id"]
	for _, c := range peers {
		handle := call("attach", obj{"plugin": "janus.plugin.videoroom"})["data"].(obj)["id"]
		message := func(body obj, local *webrtc.SessionDescription) obj {
			body["room"] = 34567
			req := obj{"handle_id": handle, "body": body}
			if local != nil {
				req["jsep"] = obj{"type": local.Type.String(), "sdp": local.SDP, "trickle": false}
			}
			return call("message", req)
		}
		if c.slot == 0 {
			message(obj{"request": "create", "audiocodec": "opus"}, nil)
			message(obj{"request": "join", "ptype": "publisher", "id": 777}, nil)
			offer := c.local(true)
			answer := message(obj{"request": "publish"}, &offer)["jsep"].(obj)
			must(c.pc.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeAnswer, SDP: answer["sdp"].(string)}))
			ready(peers[:1])
			time.Sleep(100 * time.Millisecond)
		} else {
			offer := message(obj{"request": "join", "ptype": "subscriber", "streams": []obj{{"feed": 777}}}, nil)["jsep"].(obj)
			must(c.pc.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeOffer, SDP: offer["sdp"].(string)}))
			answer := c.local(false)
			message(obj{"request": "start"}, &answer)
		}
	}
	must(ws.SetReadDeadline(time.Time{}))
	go func() {
		for {
			if _, _, err := ws.ReadMessage(); err != nil {
				return
			}
		}
	}()
}
