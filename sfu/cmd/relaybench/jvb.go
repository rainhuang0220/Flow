package main

import (
	"fmt"
	"strings"

	"github.com/pion/webrtc/v4"
)

// For this Opus-only test, translate the local Colibri 2 transport to an
// offer, like a conference controller. Media travels through JVB itself.
func jvbOffer(transport obj, ssrc uint32) webrtc.SessionDescription {
	fp := transport["fingerprints"].([]any)[0].(obj)
	lines := []string{"v=0", "o=- 1 1 IN IP4 127.0.0.1", "s=-", "t=0 0", "a=group:BUNDLE 0", "a=msid-semantic: WMS *", "m=audio 9 UDP/TLS/RTP/SAVPF 111", "c=IN IP4 0.0.0.0", "a=mid:0", "a=rtcp-mux", "a=setup:actpass",
		"a=ice-ufrag:" + transport["ufrag"].(string), "a=ice-pwd:" + transport["pwd"].(string),
		fmt.Sprintf("a=fingerprint:%s %s", fp["hash"], fp["fingerprint"]),
		"a=rtpmap:111 opus/48000/2", "a=fmtp:111 minptime=10;useinbandfec=1"}
	if ssrc == 0 {
		lines = append(lines, "a=recvonly")
	} else {
		lines = append(lines, "a=sendonly", "a=msid:stage mic", fmt.Sprintf("a=ssrc:%d cname:stage", ssrc), fmt.Sprintf("a=ssrc:%d msid:stage mic", ssrc))
	}
	for _, item := range transport["candidates"].([]any) {
		a := item.(obj)
		if a["protocol"] != "udp" {
			continue
		}
		lines = append(lines, fmt.Sprintf("a=candidate:%v 1 udp %v %v %v typ %v", a["foundation"], a["priority"], a["ip"], a["port"], a["type"]))
	}
	lines = append(lines, "a=end-of-candidates", "")
	return webrtc.SessionDescription{Type: webrtc.SDPTypeOffer, SDP: strings.Join(lines, "\r\n")}
}

func jvbAnswer(desc webrtc.SessionDescription) obj {
	transport := obj{"rtcp-mux": true, "xmlns": "urn:xmpp:jingle:transports:ice-udp:1"}
	var candidates []obj
	for _, line := range strings.Split(desc.SDP, "\r\n") {
		key, val, _ := strings.Cut(line, ":")
		switch key {
		case "a=ice-ufrag":
			transport["ufrag"] = val
		case "a=ice-pwd":
			transport["pwd"] = val
		case "a=fingerprint":
			hash, fingerprint, _ := strings.Cut(val, " ")
			transport["fingerprints"] = []obj{{"hash": hash, "fingerprint": fingerprint, "setup": "active"}}
		case "a=candidate":
			a := strings.Fields(val)
			if len(a) < 8 || a[1] != "1" || !strings.EqualFold(a[2], "udp") {
				continue
			}
			candidates = append(candidates, obj{"foundation": a[0], "component": "1", "protocol": "udp", "priority": a[3], "ip": a[4], "port": a[5], "type": a[7], "generation": "0", "network": "0", "id": fmt.Sprint(len(candidates) + 1)})
		}
	}
	if len(candidates) == 0 {
		panic("no local UDP candidate")
	}
	transport["candidates"] = candidates
	return obj{"transport": transport}
}

func joinJVB(peers []*endpoint) {
	const base = "http://127.0.0.1:8080/colibri/v2/conferences/"
	const meeting = "0d83833a-2247-4cae-b4d9-e673635071ba"
	var ssrc uint32
	media := obj{"type": "audio", "payload-types": []obj{{"name": "opus", "id": "111", "channels": "2", "clockrate": "48000", "parameters": obj{"minptime": "10", "useinbandfec": "1"}}}}
	for i, c := range peers {
		id := fmt.Sprintf("%08x", i+1)
		member := obj{"create": true, "id": id, "stats-id": id, "medias": []obj{media}, "transport": obj{"ice-controlling": true}, "capabilities": []string{"source-names"}}
		var conf obj
		if i == 0 {
			conf = request("POST", base, obj{"meeting-id": meeting, "name": "bench@muc.meet.jitsi", "create": true, "endpoints": []obj{member}})
		} else {
			conf = request("PATCH", base+meeting, obj{"endpoints": []obj{member}})
		}
		transport := conf["endpoints"].([]any)[0].(obj)["transport"].(obj)["transport"].(obj)
		must(c.pc.SetRemoteDescription(jvbOffer(transport, ssrc)))
		local := c.local(false)
		ep := obj{"id": id, "transport": jvbAnswer(local)}
		if i == 0 {
			ssrc = uint32(c.pc.GetSenders()[0].GetParameters().Encodings[0].SSRC)
			ep["sources"] = []obj{{"type": "audio", "id": id + "-a0", "sources": []obj{{"ssrc": ssrc, "name": id + "-a0", "parameters": obj{"msid": "stage mic"}}}}}
		}
		request("PATCH", base+meeting, obj{"endpoints": []obj{ep}})
	}
}
