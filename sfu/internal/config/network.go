package config

import (
	"fmt"
	"net"
	"os"
	"strconv"
	"strings"
)

// ApplyNetwork reads the SFU's public ICE settings from the environment.
// Empty values keep the loopback-friendly defaults. Credentials are stored
// for pion and are never returned by an error string.
func ApplyNetwork(w *WebRTCConfig) error {
	if ips := strings.TrimSpace(os.Getenv("SFU_NAT_IPS")); ips != "" {
		for _, part := range strings.Split(ips, ",") {
			part = strings.TrimSpace(part)
			ip := net.ParseIP(part)
			if ip == nil || ip.To4() == nil {
				return fmt.Errorf("SFU_NAT_IPS must be a comma-separated list of IPv4 addresses")
			}
			w.NATIPs = append(w.NATIPs, ip.To4().String())
		}
	}

	min, minSet, err := envPort("SFU_UDP_PORT_MIN")
	if err != nil {
		return err
	}
	max, maxSet, err := envPort("SFU_UDP_PORT_MAX")
	if err != nil {
		return err
	}
	mux, muxSet, err := envPort("SFU_UDP_MUX_PORT")
	if err != nil {
		return err
	}
	if muxSet && (minSet || maxSet) {
		return fmt.Errorf("set SFU_UDP_MUX_PORT or SFU_UDP_PORT_MIN/MAX, not both")
	}
	if minSet != maxSet {
		return fmt.Errorf("SFU_UDP_PORT_MIN and SFU_UDP_PORT_MAX must be set together")
	}
	if minSet && min > max {
		return fmt.Errorf("SFU_UDP_PORT_MIN must be less than or equal to SFU_UDP_PORT_MAX")
	}
	if minSet {
		w.UDPPortMin = min
		w.UDPPortMax = max
	}
	if muxSet {
		w.UDPMuxPort = mux
	}

	raw := strings.TrimSpace(os.Getenv("SFU_ICE_SERVERS"))
	if raw == "" {
		return nil
	}
	user := os.Getenv("SFU_TURN_USERNAME")
	cred := os.Getenv("SFU_TURN_CREDENTIAL")
	var servers []ICEServer
	needsTurn := false
	for _, part := range strings.Split(raw, ",") {
		url := strings.TrimSpace(part)
		if url == "" {
			continue
		}
		switch {
		case strings.HasPrefix(url, "stun:"), strings.HasPrefix(url, "stuns:"):
			servers = append(servers, ICEServer{URLs: []string{url}})
		case strings.HasPrefix(url, "turn:"), strings.HasPrefix(url, "turns:"):
			needsTurn = true
			servers = append(servers, ICEServer{URLs: []string{url}, Username: user, Credential: cred})
		default:
			return fmt.Errorf("SFU_ICE_SERVERS entries must start with stun:, stuns:, turn:, or turns:")
		}
	}
	if len(servers) == 0 {
		return fmt.Errorf("SFU_ICE_SERVERS did not contain a URL")
	}
	if needsTurn && (user == "" || cred == "") {
		return fmt.Errorf("TURN urls require SFU_TURN_USERNAME and SFU_TURN_CREDENTIAL")
	}
	w.ICEServers = servers
	return nil
}

func envPort(name string) (uint16, bool, error) {
	raw := strings.TrimSpace(os.Getenv(name))
	if raw == "" {
		return 0, false, nil
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n < 1 || n > 65535 {
		return 0, true, fmt.Errorf("%s must be a UDP port from 1 to 65535", name)
	}
	return uint16(n), true, nil
}
