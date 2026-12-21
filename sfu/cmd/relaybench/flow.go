package main

import (
	"fmt"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/gorilla/websocket"
	"github.com/pion/rtp"
	"github.com/pion/rtp/codecs"
	"github.com/pion/webrtc/v4"
	"github.com/pion/webrtc/v4/pkg/media/ivfreader"
	"github.com/txhy/sfu/internal/admission"
)

func joinFlow(peers []*endpoint, room string, audio, video bool) {
	for _, c := range peers {
		if c.slot > 0 {
			for _, kind := range []webrtc.RTPCodecType{webrtc.RTPCodecTypeAudio, webrtc.RTPCodecTypeVideo} {
				if (kind == webrtc.RTPCodecTypeAudio && !audio) || (kind == webrtc.RTPCodecTypeVideo && !video) {
					continue
				}
				_, err := c.pc.AddTransceiverFromKind(kind, webrtc.RTPTransceiverInit{Direction: webrtc.RTPTransceiverDirectionRecvonly})
				must(err)
			}
		}
		id := int64(c.slot + 1)
		ticket, e := admission.Sign("capacity-admission-secret-do-not-use", admission.Claims{
			Exp: time.Now().Add(5 * time.Minute).Unix(), JTI: fmt.Sprintf("%016x%016x", room[0], id),
			Name: fmt.Sprintf("c%d", id), PID: id, Room: room, UID: id})
		must(e)
		ws, _, e := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(os.Getenv("FLOW_URL"), "http")+"/ws?ticket="+url.QueryEscape(ticket), nil)
		must(e)
		go c.signal(ws)
	}
	ready(peers)
}

func (c *endpoint) signal(ws *websocket.Conn) {
	defer ws.Close()
	var queued []webrtc.ICECandidateInit
	for {
		var m struct {
			Type string
			Data struct {
				SDP       webrtc.SessionDescription
				Candidate *webrtc.ICECandidateInit
			}
		}
		if e := ws.ReadJSON(&m); e != nil {
			return
		}
		switch m.Type {
		case "joined", "offer":
			if m.Type == "offer" {
				offers.Add(1)
				must(c.pc.SetRemoteDescription(m.Data.SDP))
			}
			desc := c.local(m.Type == "joined")
			// Match the browser's inactive placeholder. Pion only creates recvonly
			// transceivers without a track. The SFU offers the actual tracks later.
			if m.Type == "joined" && c.slot > 0 {
				desc.SDP = strings.ReplaceAll(desc.SDP, "a=recvonly", "a=inactive")
			}
			must(ws.WriteJSON(obj{"type": desc.Type.String(), "data": obj{"sdp": desc}}))
		case "answer":
			must(c.pc.SetRemoteDescription(m.Data.SDP))
			for _, cand := range queued {
				must(c.pc.AddICECandidate(cand))
			}
			queued = nil
		case "ice-candidate":
			if m.Data.Candidate != nil {
				if c.pc.RemoteDescription() == nil {
					queued = append(queued, *m.Data.Candidate)
				} else {
					must(c.pc.AddICECandidate(*m.Data.Candidate))
				}
			}
		case "error":
			panic("Flow signaling failed")
		}
	}
}

func publishVideo(track *webrtc.TrackLocalStaticRTP) {
	f, e := os.Open("scene.ivf")
	must(e)
	defer f.Close()
	r, _, e := ivfreader.NewWith(f)
	must(e)
	pkt := rtp.NewPacketizer(1200, 96, 1, &codecs.VP8Payloader{}, rtp.NewRandomSequencer(), 90000)
	tick := time.NewTicker(time.Second / 30)
	defer tick.Stop()
	for i := 0; i < (*warm+*duration)*30+5; i++ {
		frame, _, e := r.ParseNextFrame()
		must(e)
		<-tick.C
		for _, p := range pkt.Packetize(frame, 3000) {
			must(track.WriteRTP(p))
		}
	}
}
