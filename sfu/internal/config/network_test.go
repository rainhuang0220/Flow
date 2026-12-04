package config

import (
	"strings"
	"testing"
)

func TestApplyNetworkDefaultsStayPut(t *testing.T) {
	w := WebRTCConfig{ICEServers: []ICEServer{{URLs: []string{"stun:stun.l.google.com:19302"}}}}
	if err := ApplyNetwork(&w); err != nil {
		t.Fatal(err)
	}
	if len(w.NATIPs) != 0 || w.UDPMuxPort != 0 || w.UDPPortMin != 0 {
		t.Fatalf("unexpected network override: %+v", w)
	}
	if len(w.ICEServers) != 1 {
		t.Fatalf("default ICE servers replaced: %+v", w.ICEServers)
	}
}

func TestApplyNetworkRejectsPartialRangeAndMixedModes(t *testing.T) {
	t.Setenv("SFU_UDP_PORT_MIN", "40000")
	w := WebRTCConfig{}
	if err := ApplyNetwork(&w); err == nil || !strings.Contains(err.Error(), "together") {
		t.Fatalf("partial range: %v", err)
	}

	t.Setenv("SFU_UDP_PORT_MAX", "40100")
	t.Setenv("SFU_UDP_MUX_PORT", "3478")
	if err := ApplyNetwork(&w); err == nil || !strings.Contains(err.Error(), "not both") {
		t.Fatalf("mixed mode: %v", err)
	}
}

func TestApplyNetworkRejectsIPv6AndOpenTurn(t *testing.T) {
	t.Setenv("SFU_NAT_IPS", "2001:db8::1")
	w := WebRTCConfig{}
	if err := ApplyNetwork(&w); err == nil {
		t.Fatal("ipv6 accepted")
	}

	t.Setenv("SFU_NAT_IPS", "203.0.113.10")
	t.Setenv("SFU_ICE_SERVERS", "turn:203.0.113.10:3478")
	if err := ApplyNetwork(&w); err == nil || strings.Contains(err.Error(), "203.0.113.10") && strings.Contains(err.Error(), "secret") {
		t.Fatal(err)
	}
	err := ApplyNetwork(&WebRTCConfig{})
	if err == nil || strings.Contains(err.Error(), "turn:203.0.113.10") {
		t.Fatalf("error leaked a url or was nil: %v", err)
	}
}

func TestApplyNetworkKeepsTurnSecretOutOfTheErrorAndParses(t *testing.T) {
	t.Setenv("SFU_NAT_IPS", "203.0.113.10, 203.0.113.11")
	t.Setenv("SFU_UDP_MUX_PORT", "50000")
	t.Setenv("SFU_ICE_SERVERS", "stun:stun.example:19302, turn:turn.example:3478")
	t.Setenv("SFU_TURN_USERNAME", "sfu-user")
	t.Setenv("SFU_TURN_CREDENTIAL", "sfu-secret-value")
	w := WebRTCConfig{}
	if err := ApplyNetwork(&w); err != nil {
		t.Fatal(err)
	}
	if len(w.NATIPs) != 2 || w.NATIPs[0] != "203.0.113.10" || w.UDPMuxPort != 50000 {
		t.Fatalf("%+v", w)
	}
	if w.ICEServers[1].Credential != "sfu-secret-value" || w.ICEServers[0].Credential != "" {
		t.Fatalf("credential assignment: %+v", w.ICEServers)
	}
}
