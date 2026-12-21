// Command capacity compares three policies on the same SFU. "mesh" means
// all clients publish and subscribe (not P2P). "gated" keeps the same
// publishers but grants only one the floor. "hosted" has one sender.
//
// It counts PeerConnections, published tracks, subscriptions, forwarded and
// dropped RTP writes, goroutines and process RSS. The packets are synthetic
// PCMU. This is not sfu/cmd/loadtest and it does not report that tool's
// delivery rate. A listener that sends no RTP is not counted as a publisher.
package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/gorilla/websocket"
	"github.com/pion/rtp"
	"github.com/pion/webrtc/v4"
	"github.com/txhy/sfu/internal/admission"
	"github.com/txhy/sfu/internal/config"
	"github.com/txhy/sfu/internal/sfu"
)

const secret = "capacity-admission-secret-do-not-use"

func main() {
	n := flag.Int("n", 20, "clients per room")
	rooms := flag.Int("rooms", 1, "independent rooms")
	mode := flag.String("mode", "hosted", "hosted, gated or mesh")
	dur := flag.Duration("dur", 10*time.Second, "media window after everyone has joined")
	serverOnly := flag.Bool("server", false, "run only the SFU and print its URL; the clients are another process")
	split := flag.Bool("split", false, "start this binary again as the SFU and measure that process")
	flag.Parse()
	if *serverOnly {
		runServer()
		return
	}
	if *split {
		runSplit(*n, *rooms, *mode, *dur)
		return
	}
	if *n < 2 || *rooms < 1 || (*mode != "hosted" && *mode != "mesh" && *mode != "gated") {
		fmt.Fprintln(os.Stderr, "need -n >= 2, -rooms >= 1, -mode hosted|mesh|gated")
		os.Exit(2)
	}

	cfg := config.DefaultConfig()
	cfg.WebRTC.ICEServers = nil
	cfg.Admission.Secret = secret
	cfg.Admission.InternalToken = "capacity-internal"
	cfg.Room.MaxParticipants = *n + 10
	cfg.Room.MaxRooms = *rooms + 10
	server := sfu.NewServer(cfg)
	mem := admission.NewMemory()
	server.SetVerifier(mem)
	httpSrv := httptest.NewServer(server.Handler())
	defer httpSrv.Close()
	defer server.Close()
	wsBase := "ws" + httpSrv.URL[len("http"):]

	fmt.Printf("host %s/%s cpus=%d mode=%s rooms=%d clients_per_room=%d window=%s\n",
		runtime.GOOS, runtime.GOARCH, runtime.NumCPU(), *mode, *rooms, *n, dur.String())
	fmt.Printf("goroutines_before=%d heap_before=%dMiB maxrss_before=%dMiB\n", runtime.NumGoroutine(), heapMiB(), maxRSSMiB())

	var all []*client
	var joinMS []float64
	var mu sync.Mutex
	setupStart := time.Now()
	var wg sync.WaitGroup
	for r := 0; r < *rooms; r++ {
		room := fmt.Sprintf("cap-%d", r)
		if *mode != "mesh" {
			postGrant(httpSrv.URL, room, 1, 1)
		}
		for i := 0; i < *n; i++ {
			wg.Add(1)
			go func(room string, i int) {
				defer wg.Done()
				publish := *mode != "hosted" || i == 0
				c, ms, err := dial(wsBase, room, i, publish)
				mu.Lock()
				defer mu.Unlock()
				if err != nil {
					fmt.Printf("join fail room=%s i=%d %v\n", room, i, err)
					return
				}
				all = append(all, c)
				joinMS = append(joinMS, ms)
			}(room, i)
		}
	}
	wg.Wait()
	fmt.Printf("connected %d/%d in %s p50=%s p95=%s p99=%s\n",
		len(all), *n**rooms, time.Since(setupStart).Round(time.Millisecond),
		pct(joinMS, 0.50), pct(joinMS, 0.95), pct(joinMS, 0.99))

	// Keep setup and renegotiation outside the receiver measurement.
	time.Sleep(time.Second)
	startCounts := make([]uint64, len(all))
	for i, c := range all {
		startCounts[i] = c.rx.Load()
	}
	time.Sleep(*dur)
	var received uint64
	active := 0
	for i, c := range all {
		count := c.rx.Load() - startCounts[i]
		received += count
		if count > 0 {
			active++
		}
	}
	fmt.Printf("receivers=%d received_packets=%d payload_bytes=%d\n", active, received, received*160)

	var published, subs int
	var forwarded, dropped float64
	for r := 0; r < *rooms; r++ {
		p, s, f, d := roomStats(httpSrv.URL, fmt.Sprintf("cap-%d", r))
		published += p
		subs += s
		forwarded += f
		dropped += d
	}
	var cpu syscall.Rusage
	_ = syscall.Getrusage(syscall.RUSAGE_SELF, &cpu)
	fmt.Printf("peers=%d published=%d subscriptions=%d forwarded_writes=%.0f dropped_by_grant=%.0f\n",
		len(all), published, subs, forwarded, dropped)
	fmt.Printf("goroutines_during=%d heap_during=%dMiB maxrss=%dMiB cpu_user=%.1fs cpu_sys=%.1fs\n",
		runtime.NumGoroutine(), heapMiB(), maxRSSMiB(), time.Duration(cpu.Utime.Nano()).Seconds(), time.Duration(cpu.Stime.Nano()).Seconds())

	for _, c := range all {
		c.close()
	}
	time.Sleep(2 * time.Second)
	runtime.GC()
	fmt.Printf("goroutines_after_close=%d heap_after=%dMiB maxrss=%dMiB\n", runtime.NumGoroutine(), heapMiB(), maxRSSMiB())
	if len(all) != *n**rooms {
		os.Exit(1)
	}
}

type client struct {
	rx atomic.Uint64
	ws *websocket.Conn
	pc *webrtc.PeerConnection
}

func dial(wsBase, room string, index int, publish bool) (*client, float64, error) {
	pid := int64(index + 1)
	ticket, err := admission.Sign(secret, admission.Claims{
		Exp:  time.Now().Add(5 * time.Minute).Unix(),
		JTI:  ticketID(room, pid),
		Name: fmt.Sprintf("c%d", index),
		PID:  pid,
		Room: room,
		UID:  pid,
	})
	if err != nil {
		return nil, 0, err
	}
	pc, err := webrtc.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		return nil, 0, err
	}
	if publish {
		track, err := webrtc.NewTrackLocalStaticRTP(webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypePCMU}, "audio", "pub")
		if err != nil {
			pc.Close()
			return nil, 0, err
		}
		if _, err := pc.AddTrack(track); err != nil {
			pc.Close()
			return nil, 0, err
		}
		done := make(chan struct{})
		pc.OnConnectionStateChange(func(state webrtc.PeerConnectionState) {
			if state == webrtc.PeerConnectionStateClosed {
				close(done)
			}
		})
		go pump(track, done)
	} else if _, err := pc.AddTransceiverFromKind(webrtc.RTPCodecTypeAudio, webrtc.RTPTransceiverInit{
		Direction: webrtc.RTPTransceiverDirectionRecvonly,
	}); err != nil {
		pc.Close()
		return nil, 0, err
	}
	start := time.Now()
	ws, _, err := websocket.DefaultDialer.Dial(wsBase+"/ws?ticket="+url.QueryEscape(ticket), nil)
	if err != nil {
		pc.Close()
		return nil, 0, err
	}
	c := &client{ws: ws, pc: pc}
	pc.OnTrack(func(t *webrtc.TrackRemote, _ *webrtc.RTPReceiver) {
		for {
			if _, _, err := t.ReadRTP(); err != nil {
				return
			}
			c.rx.Add(1)
		}
	})
	joined := make(chan struct{})
	go c.read(joined)
	select {
	case <-joined:
	case <-time.After(45 * time.Second):
		c.close()
		return nil, 0, fmt.Errorf("no joined")
	}
	offer, err := pc.CreateOffer(nil)
	if err != nil {
		c.close()
		return nil, 0, err
	}
	// This harness sends no trickled candidates. Include local candidates
	// in the initial offer instead of relying on peer-reflexive discovery.
	gathered := webrtc.GatheringCompletePromise(pc)
	if err := pc.SetLocalDescription(offer); err != nil {
		c.close()
		return nil, 0, err
	}
	select {
	case <-gathered:
	case <-time.After(5 * time.Second):
		c.close()
		return nil, 0, fmt.Errorf("ICE gathering timed out")
	}
	initial := *pc.LocalDescription()
	if !publish {
		// Match the browser's inactive placeholder until the SFU offers a
		// track. A recvonly offer creates an empty sender on the bridge and
		// makes Pion continuously request renegotiation.
		initial.SDP = strings.ReplaceAll(initial.SDP, "a=recvonly", "a=inactive")
	}
	c.send("offer", map[string]any{"sdp": initial})
	deadline := time.Now().Add(45 * time.Second)
	for pc.ConnectionState() != webrtc.PeerConnectionStateConnected && time.Now().Before(deadline) {
		time.Sleep(20 * time.Millisecond)
	}
	if pc.ConnectionState() != webrtc.PeerConnectionStateConnected {
		c.close()
		return nil, 0, fmt.Errorf("not connected")
	}
	return c, float64(time.Since(start).Microseconds()) / 1000, nil
}

func (c *client) read(joined chan struct{}) {
	for {
		_, raw, err := c.ws.ReadMessage()
		if err != nil {
			return
		}
		var msg struct {
			Type string          `json:"type"`
			Data json.RawMessage `json:"data"`
		}
		if json.Unmarshal(raw, &msg) != nil {
			continue
		}
		switch msg.Type {
		case "joined":
			select {
			case <-joined:
			default:
				close(joined)
			}
		case "offer":
			var data struct {
				SDP webrtc.SessionDescription `json:"sdp"`
			}
			if json.Unmarshal(msg.Data, &data) != nil {
				continue
			}
			if c.pc.SetRemoteDescription(data.SDP) != nil {
				continue
			}
			answer, err := c.pc.CreateAnswer(nil)
			if err != nil {
				continue
			}
			if c.pc.SetLocalDescription(answer) != nil {
				continue
			}
			c.send("answer", map[string]any{"sdp": c.pc.LocalDescription()})
		case "answer":
			var data struct {
				SDP webrtc.SessionDescription `json:"sdp"`
			}
			if json.Unmarshal(msg.Data, &data) == nil {
				_ = c.pc.SetRemoteDescription(data.SDP)
			}
		case "ice-candidate":
			var data struct {
				Candidate *webrtc.ICECandidateInit `json:"candidate"`
			}
			if json.Unmarshal(msg.Data, &data) == nil && data.Candidate != nil {
				_ = c.pc.AddICECandidate(*data.Candidate)
			}
		}
	}
}

func (c *client) send(kind string, data any) {
	raw, _ := json.Marshal(data)
	body, _ := json.Marshal(map[string]any{"type": kind, "data": json.RawMessage(raw)})
	_ = c.ws.WriteMessage(websocket.TextMessage, body)
}

func (c *client) close() {
	_ = c.ws.Close()
	_ = c.pc.Close()
}

func pump(track *webrtc.TrackLocalStaticRTP, done <-chan struct{}) {
	ticker := time.NewTicker(20 * time.Millisecond)
	defer ticker.Stop()
	var seq uint16
	var ts uint32
	for {
		select {
		case <-done:
			return
		case <-ticker.C:
		}
		pkt := &rtp.Packet{
			Header:  rtp.Header{Version: 2, PayloadType: 0, SequenceNumber: seq, Timestamp: ts, SSRC: 1},
			Payload: make([]byte, 160),
		}
		seq++
		ts += 160
		if err := track.WriteRTP(pkt); err != nil {
			return
		}
	}
}

func postGrant(base, room string, pid, gen int64) {
	body, _ := json.Marshal(map[string]any{
		"mode": "hosted", "floorParticipantId": pid, "floorGen": gen,
		"screenParticipantId": nil, "screenGen": 0,
	})
	req, _ := http.NewRequest(http.MethodPost, base+"/internal/rooms/"+room+"/grant", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Flow-Internal", "capacity-internal")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		fmt.Println("grant", err)
		return
	}
	res.Body.Close()
}

func roomStats(base, room string) (published, subs int, forwarded, dropped float64) {
	req, _ := http.NewRequest(http.MethodGet, base+"/internal/rooms/"+room, nil)
	req.Header.Set("X-Flow-Internal", "capacity-internal")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return
	}
	defer res.Body.Close()
	var payload struct {
		Published     int     `json:"published"`
		Subscriptions int     `json:"subscriptions"`
		Forwarded     float64 `json:"forwarded"`
		Dropped       float64 `json:"dropped"`
	}
	_ = json.NewDecoder(res.Body).Decode(&payload)
	return payload.Published, payload.Subscriptions, payload.Forwarded, payload.Dropped
}

func pct(values []float64, p float64) string {
	if len(values) == 0 {
		return "n/a"
	}
	sorted := append([]float64(nil), values...)
	sort.Float64s(sorted)
	idx := int(float64(len(sorted)-1) * p)
	return fmt.Sprintf("%.0fms", sorted[idx])
}

func runServer() {
	cfg := config.DefaultConfig()
	cfg.WebRTC.ICEServers = nil
	cfg.Admission.Secret = secret
	cfg.Admission.InternalToken = "capacity-internal"
	cfg.Room.MaxParticipants = 400
	cfg.Room.MaxRooms = 32
	server := sfu.NewServer(cfg)
	server.SetVerifier(admission.NewMemory())
	httpSrv := httptest.NewServer(server.Handler())
	defer httpSrv.Close()
	defer server.Close()
	fmt.Printf("url=%s\n", httpSrv.URL)
	os.Stdout.Sync()
	_, _ = io.Copy(io.Discard, os.Stdin)
}

func runSplit(n, rooms int, mode string, dur time.Duration) {
	exe, err := os.Executable()
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	cmd := exec.Command(exe, "-server")
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	stdin, err := cmd.StdinPipe()
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	cmd.Stderr = os.Stderr
	if err := cmd.Start(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	defer func() {
		_ = cmd.Process.Kill()
		_, _ = cmd.Process.Wait()
	}()
	reader := bufio.NewReader(stdout)
	line, err := reader.ReadString('\n')
	if err != nil || !strings.HasPrefix(line, "url=") {
		fmt.Fprintf(os.Stderr, "sfu did not print its url: %q (%v)\n", line, err)
		os.Exit(1)
	}
	base := strings.TrimSpace(strings.TrimPrefix(line, "url="))
	fmt.Printf("sfu_pid=%d sfu_url=%s\n", cmd.Process.Pid, base)
	before := processRSS(cmd.Process.Pid)
	// Clients in this process. The numbers below are the SFU process only.
	os.Args = []string{exe, "-n", strconv.Itoa(n), "-rooms", strconv.Itoa(rooms), "-mode", mode, "-dur", dur.String()}
	// Re-entering main would parse flags twice. Dial against the child instead.
	fmt.Printf("sfu_rss_before_clients=%dKiB\n", before)
	runClients(base, n, rooms, mode, dur)
	fmt.Printf("sfu_rss_during=%dKiB sfu_cpu=%s\n", processRSS(cmd.Process.Pid), processCPU(cmd.Process.Pid))
	_ = stdin.Close()
}

func runClients(base string, n, rooms int, mode string, dur time.Duration) {
	wsBase := "ws" + strings.TrimPrefix(base, "http")
	var all []*client
	var mu sync.Mutex
	var wg sync.WaitGroup
	for r := 0; r < rooms; r++ {
		room := fmt.Sprintf("cap-%d", r)
		if mode != "mesh" {
			postGrant(base, room, 1, 1)
		}
		for i := 0; i < n; i++ {
			wg.Add(1)
			go func(room string, i int) {
				defer wg.Done()
				publish := mode != "hosted" || i == 0
				c, _, err := dial(wsBase, room, i, publish)
				mu.Lock()
				defer mu.Unlock()
				if err != nil {
					fmt.Printf("join fail room=%s i=%d %v\n", room, i, err)
					return
				}
				all = append(all, c)
			}(room, i)
		}
	}
	wg.Wait()
	fmt.Printf("split_clients=%d/%d\n", len(all), n*rooms)
	time.Sleep(dur)
	var published, subs int
	var forwarded, dropped float64
	for r := 0; r < rooms; r++ {
		p, s, f, d := roomStats(base, fmt.Sprintf("cap-%d", r))
		published += p
		subs += s
		forwarded += f
		dropped += d
	}
	fmt.Printf("sfu_published=%d sfu_subscriptions=%d sfu_forwarded=%.0f sfu_dropped=%.0f\n",
		published, subs, forwarded, dropped)
	for _, c := range all {
		c.close()
	}
	time.Sleep(time.Second)
	if len(all) != n*rooms {
		os.Exit(1)
	}
}

func processRSS(pid int) int {
	out, err := exec.Command("ps", "-o", "rss=", "-p", strconv.Itoa(pid)).Output()
	if err != nil {
		return 0
	}
	n, _ := strconv.Atoi(strings.TrimSpace(string(out)))
	return n
}

func processCPU(pid int) string {
	out, err := exec.Command("ps", "-o", "%cpu=", "-p", strconv.Itoa(pid)).Output()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

func ticketID(room string, pid int64) string {
	var h uint64
	for _, c := range room {
		h = h*131 + uint64(c)
	}
	return fmt.Sprintf("%032x", h<<32|uint64(pid))
}

func heapMiB() uint64 {
	var m runtime.MemStats
	runtime.ReadMemStats(&m)
	return m.HeapAlloc / (1024 * 1024)
}

func maxRSSMiB() uint64 {
	var r syscall.Rusage
	if syscall.Getrusage(syscall.RUSAGE_SELF, &r) != nil {
		return 0
	}
	// darwin reports Maxrss in bytes. linux reports kilobytes.
	rss := uint64(r.Maxrss)
	if runtime.GOOS != "darwin" {
		rss *= 1024
	}
	return rss / (1024 * 1024)
}
