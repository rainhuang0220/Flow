// relaybench measures a one-to-many WebRTC media path. The same process sends
// and receives so packet timings share a monotonic clock. Run via run.sh.
package main

import (
	"bytes"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"math"
	"net/http"
	"os"
	"sort"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"github.com/pion/rtp"
	"github.com/pion/webrtc/v4"
	"github.com/pion/webrtc/v4/pkg/media/oggreader"
)

type obj = map[string]any

var engine = flag.String("engine", "flow", "flow, janus or jvb")
var participants = flag.Int("n", 20, "one presenter and n-1 listeners")
var warm = flag.Int("warm", 8, "warm-up seconds")
var duration = flag.Int("seconds", 10, "measurement seconds")
var pid = flag.Int("pid", 0, "pid of server inside benchmark container")
var split = flag.Bool("split", false, "separate audio and screen rooms for Flow control")
var screen = flag.Bool("screen", false, "add VP8 video in the Flow experiment")
var client = &http.Client{Timeout: 6 * time.Second}

func must(err error) {
	if err != nil {
		panic(err)
	}
}

func number(v string) int { n, e := strconv.Atoi(v); must(e); return n }

// Linux /proc/[pid]/stat: fields 14 and 15 count process-wide CPU ticks,
// and field 24 counts resident pages. inside.sh checks for 100 ticks/s.
func stats(id int) (int, int) {
	b, e := os.ReadFile(fmt.Sprintf("/proc/%d/stat", id))
	must(e)
	fields := strings.Fields(string(b[bytes.LastIndexByte(b, ')')+1:]))
	return number(fields[11]) + number(fields[12]), number(fields[21]) * os.Getpagesize() / 1024
}

type endpoint struct {
	pc           *webrtc.PeerConnection
	slot         int
	audio, video *webrtc.TrackLocalStaticRTP
}

func newEndpoint(slot int, sendAudio, sendVideo bool) *endpoint {
	pc, e := webrtc.NewPeerConnection(webrtc.Configuration{})
	must(e)
	c := &endpoint{pc: pc, slot: slot}
	add := func(codec, id string) *webrtc.TrackLocalStaticRTP {
		track, e := webrtc.NewTrackLocalStaticRTP(webrtc.RTPCodecCapability{MimeType: codec}, id, "stage")
		must(e)
		sender, e := pc.AddTrack(track)
		must(e)
		go func() {
			for {
				if _, _, e := sender.ReadRTCP(); e != nil {
					return
				}
			}
		}()
		return track
	}
	if slot == 0 {
		if sendAudio {
			c.audio = add(webrtc.MimeTypeOpus, "mic")
		}
		if sendVideo {
			c.video = add(webrtc.MimeTypeVP8, "screen")
		}
	}
	pc.OnTrack(func(t *webrtc.TrackRemote, _ *webrtc.RTPReceiver) {
		for {
			packet, _, err := t.ReadRTP()
			if err != nil {
				return
			}
			now := time.Since(epoch).Nanoseconds()
			if t.Kind() == webrtc.RTPCodecTypeVideo {
				if packet.Marker {
					videoCount[slot].Add(1)
				}
				continue
			}
			index, ok := packetID[string(packet.Payload)]
			if !ok || slot == 0 {
				continue
			}
			start := sent[index].Load()
			if start != 0 {
				delays[slot][index].CompareAndSwap(0, now-start)
			}
		}
	})
	return c
}

func (c *endpoint) local(offer bool) webrtc.SessionDescription {
	var d webrtc.SessionDescription
	var e error
	if offer {
		d, e = c.pc.CreateOffer(nil)
	} else {
		d, e = c.pc.CreateAnswer(nil)
	}
	must(e)
	ch := webrtc.GatheringCompletePromise(c.pc)
	must(c.pc.SetLocalDescription(d))
	select {
	case <-ch:
	case <-time.After(5 * time.Second):
		panic("ICE gathering")
	}
	return *c.pc.LocalDescription()
}

func ready(peers []*endpoint) {
	deadline := time.Now().Add(12 * time.Second)
	for _, c := range peers {
		for c.pc.ConnectionState() != webrtc.PeerConnectionStateConnected {
			if time.Now().After(deadline) {
				panic(fmt.Sprintf("peer %d connection %s ICE %s", c.slot, c.pc.ConnectionState(), c.pc.ICEConnectionState()))
			}
			time.Sleep(10 * time.Millisecond)
		}
	}
}

var offers atomic.Int64
var epoch = time.Now()
var payloads [][]byte
var packetID = map[string]int{}
var sent []atomic.Int64
var delays [][]atomic.Int64
var videoCount []atomic.Int64

func initFixture(total int) {
	f, e := os.Open("voice.ogg")
	must(e)
	defer f.Close()
	r, _, e := oggreader.NewWith(f)
	must(e)
	for len(payloads) < total {
		data, _, err := r.ParseNextPage()
		must(err)
		if bytes.HasPrefix(data, []byte("OpusTags")) {
			continue
		}
		if len(data) != 160 {
			panic("fixture needs one 20 ms 64 kbps Opus packet per page")
		}
		if _, ok := packetID[string(data)]; ok {
			panic("non-unique Opus frame")
		}
		packetID[string(data)] = len(payloads)
		payloads = append(payloads, data)
	}
	sent = make([]atomic.Int64, total)
	videoCount = make([]atomic.Int64, *participants)
	delays = make([][]atomic.Int64, *participants)
	for i := range delays {
		delays[i] = make([]atomic.Int64, total)
	}
}

func audioPacket(track *webrtc.TrackLocalStaticRTP, i int) {
	pkt := &rtp.Packet{Header: rtp.Header{Version: 2, SequenceNumber: uint16(i + 200), Timestamp: uint32(i+1) * 960, Marker: i == 0}, Payload: payloads[i]}
	sent[i].Store(time.Since(epoch).Nanoseconds())
	must(track.WriteRTP(pkt))
}

func main() {
	flag.Parse()
	if *pid < 1 || *warm+*duration > 34 || *participants < 2 || *participants > 50 || *duration < 1 || *warm < 1 || (*split && !*screen) || (*screen && *engine != "flow") {
		panic("invalid test configuration")
	}
	count := (*warm + *duration) * 50
	initFixture(count)
	var peers []*endpoint
	for i := 0; i < *participants; i++ {
		peers = append(peers, newEndpoint(i, true, *screen && !*split))
	}
	var video *webrtc.TrackLocalStaticRTP
	switch *engine {
	case "flow":
		joinFlow(peers, "talk", true, *screen && !*split)
		video = peers[0].video
		if *split {
			second := make([]*endpoint, *participants)
			for i := range second {
				second[i] = newEndpoint(i, false, true)
			}
			joinFlow(second, "slides", false, true)
			video = second[0].video
			peers = append(peers, second...)
		}
	case "janus":
		joinJanus(peers)
	case "jvb":
		joinJVB(peers)
	default:
		panic("unknown engine")
	}
	ready(peers)
	if video != nil {
		go publishVideo(video)
	}
	mic := peers[0].audio
	var ticks, load int
	var t0 time.Time
	base := make([]int64, *participants)
	clock := time.NewTicker(20 * time.Millisecond)
	defer clock.Stop()
	for i := 0; i < count; i++ {
		<-clock.C
		if i == *warm*50 {
			for j := range base {
				base[j] = videoCount[j].Load()
			}
			ticks, _ = stats(*pid)
			load, _ = stats(os.Getpid())
			t0 = time.Now()
		}
		audioPacket(mic, i)
	}
	<-clock.C
	elapsed := time.Since(t0).Seconds()
	end, rss := stats(*pid)
	clientEnd, _ := stats(os.Getpid())
	for i := range base {
		base[i] = videoCount[i].Load() - base[i]
	}
	time.Sleep(500 * time.Millisecond)
	var all []int64
	active := 0
	for j := 1; j < *participants; j++ {
		n := 0
		for i := *warm * 50; i < count; i++ {
			if ns := delays[j][i].Load(); ns > 0 {
				all = append(all, ns)
				n++
			}
		}
		if n > 0 {
			active++
		}
	}
	sort.Slice(all, func(i, j int) bool { return all[i] < all[j] })
	pct := func(q float64) float64 {
		if len(all) == 0 {
			return -1
		}
		return float64(all[int(math.Ceil(float64(len(all))*q))-1]) / 1e6
	}
	expected := (*participants - 1) * *duration * 50
	result := obj{
		"engine": *engine, "people": *participants, "pcs": len(peers), "offers": offers.Load(),
		"active": active, "expected": expected, "received": len(all),
		"p50_ms": pct(.5), "p95_ms": pct(.95), "p99_ms": pct(.99),
		"warm_s": *warm, "seconds": elapsed,
		"server_cpu": float64(end-ticks) / elapsed, "client_cpu": float64(clientEnd-load) / elapsed, "rss_kib": rss,
	}
	videoOK := true
	if video != nil {
		result["video_frames"] = base[1:]
		for _, frames := range base[1:] {
			if math.Abs(float64(frames)-float64(*duration)*30) > 3 {
				videoOK = false
			}
		}
	}
	must(json.NewEncoder(os.Stdout).Encode(result))
	if !videoOK || len(all)*100 < expected*99 || active != *participants-1 || elapsed > float64(*duration)*1.05 {
		os.Exit(2)
	}
}

func request(method, url string, body obj) obj {
	b, e := json.Marshal(body)
	must(e)
	req, e := http.NewRequest(method, url, bytes.NewReader(b))
	must(e)
	req.Header.Set("Content-Type", "application/json")
	res, e := client.Do(req)
	must(e)
	defer res.Body.Close()
	raw, e := io.ReadAll(res.Body)
	must(e)
	if res.StatusCode/100 != 2 {
		panic(fmt.Sprintf("HTTP %d: %s", res.StatusCode, raw))
	}
	var out obj
	must(json.Unmarshal(raw, &out))
	return out
}
