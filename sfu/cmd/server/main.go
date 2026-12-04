package main

import (
	"flag"
	"net/http"
	"os"
	"strings"

	"github.com/txhy/sfu/internal/config"
	"github.com/txhy/sfu/internal/sfu"
	"github.com/txhy/sfu/pkg/logger"
)

func main() {
	portFlag := flag.String("port", "", "SFU server port. Empty uses SFU_PORT, then 7100.")
	configPath := flag.String("config", "", "Config file path")
	flag.Parse()

	cfg := config.DefaultConfig()
	if *configPath != "" {
		// Load from file if needed
	}
	port := cfg.Server.Port
	if *portFlag != "" {
		port = *portFlag
		cfg.Server.Port = port
	}
	if cfg.Admission.Secret == "" {
		logger.Error("SFU_ADMISSION_SECRET is required")
		os.Exit(1)
	}
	if cfg.Admission.InternalToken == "" {
		logger.Error("SFU_INTERNAL_TOKEN is required")
		os.Exit(1)
	}
	if cfg.Admission.ControlURL == "" && !cfg.Admission.UseMemory {
		logger.Error("set SFU_CONTROL_URL or SFU_ADMISSION_LOCAL=1")
		os.Exit(1)
	}

	// SFU_LOG_LEVEL=debug 打开 DEBUG 日志（默认 INFO）
	if os.Getenv("SFU_LOG_LEVEL") == "debug" {
		logger.SetLevel(logger.DEBUG)
	}

	logger.Info("Starting Flow SFU Server...")
	logger.Info("Bind: %s:%s", cfg.Admission.Bind, port)
	logger.Info("Max participants per room: %d", cfg.WebRTC.MaxParticipants)
	if cfg.Admission.ControlURL != "" {
		logger.Info("Admission control plane: %s", cfg.Admission.ControlURL)
	} else {
		logger.Info("Admission mode: local memory (SFU_ADMISSION_LOCAL=1)")
	}

	server := sfu.NewServer(cfg)
	if err := server.NetworkError(); err != nil {
		logger.Error("WebRTC network: %v", err)
		os.Exit(1)
	}
	if ips := cfg.WebRTC.NATIPs; len(ips) > 0 {
		logger.Info("Advertising NAT IPs: %s", strings.Join(ips, ","))
	}
	if cfg.WebRTC.UDPMuxPort != 0 {
		logger.Info("ICE UDP mux port: %d", cfg.WebRTC.UDPMuxPort)
	} else if cfg.WebRTC.UDPPortMin != 0 {
		logger.Info("ICE UDP ports: %d-%d", cfg.WebRTC.UDPPortMin, cfg.WebRTC.UDPPortMax)
	}
	logger.Info("ICE servers configured: %d", len(cfg.WebRTC.ICEServers))

	httpServer := &http.Server{
		Addr:    cfg.Admission.Bind + ":" + port,
		Handler: server.Handler(),
		// No Read/WriteTimeout: they would kill long-lived WebSocket
		// connections (cfg.Server.*Timeout only applies to plain HTTP).
	}

	logger.Info("Flow SFU Server listening on %s", httpServer.Addr)
	if err := httpServer.ListenAndServe(); err != nil {
		logger.Error("Server error: %v", err)
	}
}
