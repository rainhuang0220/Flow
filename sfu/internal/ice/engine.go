// Package ice builds the pion API used for every PeerConnection.
// A nil API means "pion defaults": ephemeral ports and no address rewrite.
// That is the localhost development path. LAN and public hosts opt in.
package ice

import (
	"fmt"
	"io"
	"net"

	"github.com/pion/webrtc/v4"
	"github.com/txhy/sfu/internal/config"
)

// Prepare returns a shared PeerConnection factory. The closer releases the
// UDP mux socket when one was opened. Both are nil when cfg does not ask
// for a public address or a fixed UDP port.
func Prepare(cfg *config.WebRTCConfig) (*webrtc.API, io.Closer, error) {
	if cfg == nil || !override(cfg) {
		return nil, nil, nil
	}
	var se webrtc.SettingEngine
	var closer io.Closer
	if len(cfg.NATIPs) > 0 {
		se.SetNAT1To1IPs(cfg.NATIPs, webrtc.ICECandidateTypeHost)
	}
	if cfg.UDPMuxPort != 0 {
		conn, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4zero, Port: int(cfg.UDPMuxPort)})
		if err != nil {
			return nil, nil, fmt.Errorf("bind SFU_UDP_MUX_PORT %d: %w", cfg.UDPMuxPort, err)
		}
		se.SetICEUDPMux(webrtc.NewICEUDPMux(nil, conn))
		closer = conn
	} else if cfg.UDPPortMin != 0 {
		if err := se.SetEphemeralUDPPortRange(cfg.UDPPortMin, cfg.UDPPortMax); err != nil {
			return nil, nil, err
		}
	}
	return webrtc.NewAPI(webrtc.WithSettingEngine(se)), closer, nil
}

func override(cfg *config.WebRTCConfig) bool {
	return len(cfg.NATIPs) > 0 || cfg.UDPMuxPort != 0 || cfg.UDPPortMin != 0
}
