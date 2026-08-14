package main

import (
	"flag"
	"net/http"
	"os"

	"github.com/txhy/sfu/internal/config"
	"github.com/txhy/sfu/internal/sfu"
	"github.com/txhy/sfu/pkg/logger"
)

func main() {
	port := flag.String("port", "7100", "SFU server port (macOS 7000 被 AirPlay 占用)")
	configPath := flag.String("config", "", "Config file path")
	flag.Parse()

	cfg := config.DefaultConfig()
	if *configPath != "" {
		// Load from file if needed
	}
	cfg.Server.Port = *port

	// SFU_LOG_LEVEL=debug 打开 DEBUG 日志（默认 INFO）
	if os.Getenv("SFU_LOG_LEVEL") == "debug" {
		logger.SetLevel(logger.DEBUG)
	}

	logger.Info("Starting Flow SFU Server...")
	logger.Info("Port: %s", *port)
	logger.Info("Max participants per room: %d", cfg.WebRTC.MaxParticipants)

	server := sfu.NewServer(cfg)

	httpServer := &http.Server{
		Addr:    ":" + *port,
		Handler: server.Handler(),
		// No Read/WriteTimeout: they would kill long-lived WebSocket
		// connections (cfg.Server.*Timeout only applies to plain HTTP).
	}

	logger.Info("Flow SFU Server listening on :%s", *port)
	if err := httpServer.ListenAndServe(); err != nil {
		logger.Error("Server error: %v", err)
	}
}
