package ice

import (
	"net"
	"strings"
	"testing"
	"time"

	"github.com/pion/webrtc/v4"
	"github.com/txhy/sfu/internal/config"
)

func TestPrepareIsNilWithoutOverrides(t *testing.T) {
	api, closer, err := Prepare(&config.WebRTCConfig{})
	if err != nil || api != nil || closer != nil {
		t.Fatalf("api=%v closer=%v err=%v", api, closer, err)
	}
}

func TestNATAddressIsAdvertised(t *testing.T) {
	api, closer, err := Prepare(&config.WebRTCConfig{NATIPs: []string{"203.0.113.10"}})
	if err != nil {
		t.Fatal(err)
	}
	if closer != nil {
		defer closer.Close()
	}
	sdp := gatherSDP(t, api)
	if !strings.Contains(sdp, "203.0.113.10") {
		t.Fatalf("NAT address missing from SDP:\n%s", sdp)
	}
}

func TestUDPPortRangeIsUsed(t *testing.T) {
	api, closer, err := Prepare(&config.WebRTCConfig{UDPPortMin: 46000, UDPPortMax: 46010})
	if err != nil {
		t.Fatal(err)
	}
	if closer != nil {
		defer closer.Close()
	}
	sdp := gatherSDP(t, api)
	if !portInSDP(sdp, 46000, 46010) {
		t.Fatalf("no host candidate in 46000-46010:\n%s", sdp)
	}
}

func TestUDPMuxBindsAnEphemeralPort(t *testing.T) {
	probe, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4zero, Port: 0})
	if err != nil {
		t.Fatal(err)
	}
	port := probe.LocalAddr().(*net.UDPAddr).Port
	probe.Close()

	api, closer, err := Prepare(&config.WebRTCConfig{UDPMuxPort: uint16(port)})
	if err != nil {
		t.Fatal(err)
	}
	if closer == nil {
		t.Fatal("mux did not retain a socket")
	}
	defer closer.Close()
	sdp := gatherSDP(t, api)
	if !strings.Contains(sdp, " "+itoa(port)+" ") && !strings.Contains(sdp, " "+itoa(port)+"\r") {
		t.Fatalf("mux port %d missing:\n%s", port, sdp)
	}
}

func gatherSDP(t *testing.T, api *webrtc.API) string {
	t.Helper()
	pc, err := api.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		t.Fatal(err)
	}
	defer pc.Close()
	if _, err := pc.CreateDataChannel("probe", nil); err != nil {
		t.Fatal(err)
	}
	offer, err := pc.CreateOffer(nil)
	if err != nil {
		t.Fatal(err)
	}
	done := webrtc.GatheringCompletePromise(pc)
	if err := pc.SetLocalDescription(offer); err != nil {
		t.Fatal(err)
	}
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("ICE gathering timed out")
	}
	return pc.LocalDescription().SDP
}

func portInSDP(sdp string, min, max int) bool {
	for _, line := range strings.Split(sdp, "\n") {
		line = strings.TrimSpace(line)
		if !strings.HasPrefix(line, "a=candidate:") {
			continue
		}
		fields := strings.Fields(line)
		if len(fields) < 6 {
			continue
		}
		port := 0
		for _, c := range fields[5] {
			if c < '0' || c > '9' {
				port = -1
				break
			}
			port = port*10 + int(c-'0')
		}
		if port >= min && port <= max {
			return true
		}
	}
	return false
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	var buf [8]byte
	i := len(buf)
	for n > 0 {
		i--
		buf[i] = byte('0' + n%10)
		n /= 10
	}
	return string(buf[i:])
}
