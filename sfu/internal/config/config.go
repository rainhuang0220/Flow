package config

import (
	"os"
	"strconv"
)

type Config struct {
	Server     ServerConfig
	Redis      RedisConfig
	WebRTC     WebRTCConfig
	Room       RoomConfig
	Admission  AdmissionConfig
	networkErr error
}

// AdmissionConfig is the SFU side of the Spring-issued join ticket.
// A signature alone never admits a peer; Verifier (HTTP or in-memory) must agree.
type AdmissionConfig struct {
	Secret         string
	ControlURL     string
	InternalToken  string
	UseMemory      bool
	AllowAnyOrigin bool
	AllowedOrigins string
	Bind           string
}

type ServerConfig struct {
	Port         string
	ReadTimeout  int
	WriteTimeout int
}

type RedisConfig struct {
	Host     string
	Port     string
	Password string
	DB       int
}

type WebRTCConfig struct {
	ICEServers      []ICEServer
	MaxBitrate      uint32
	MaxParticipants int
	SimulcastLayers int
	TWCCEnabled     bool
	REMBEnabled     bool
	NATIPs          []string
	UDPPortMin      uint16
	UDPPortMax      uint16
	UDPMuxPort      uint16
}

type ICEServer struct {
	URLs       []string
	Username   string
	Credential string
}

type RoomConfig struct {
	MaxParticipants  int
	MaxRooms         int
	IdleTimeoutSec   int64
	RecordEnabled    bool
	TranscriptionURL string
}

func DefaultConfig() *Config {
	cfg := &Config{
		Server: ServerConfig{
			// 默认 7100：macOS 的 AirPlay 接收器占用 7000
			Port:         getEnv("SFU_PORT", "7100"),
			ReadTimeout:  60,
			WriteTimeout: 60,
		},
		Redis: RedisConfig{
			// 默认空 = 不尝试连接（Redis 只用于多节点 pub/sub，单机不需要）。
			// 多节点部署显式设 REDIS_HOST 才启用；那时连不上才值得 WARN。
			Host:     getEnv("REDIS_HOST", ""),
			Port:     getEnv("REDIS_PORT", "6379"),
			Password: getEnv("REDIS_PASSWORD", ""),
			DB:       0,
		},
		WebRTC: WebRTCConfig{
			ICEServers: []ICEServer{
				{URLs: []string{"stun:stun.l.google.com:19302"}},
				{URLs: []string{"stun:stun1.l.google.com:19302"}},
			},
			MaxBitrate:      2500000, // 2.5 Mbps
			MaxParticipants: 500,
			SimulcastLayers: 3,
			TWCCEnabled:     true,
			REMBEnabled:     true,
		},
		Room: RoomConfig{
			MaxParticipants:  500,
			MaxRooms:         10000,
			IdleTimeoutSec:   300,
			RecordEnabled:    false,
			TranscriptionURL: "",
		},
		Admission: AdmissionConfig{
			Secret:         getEnv("SFU_ADMISSION_SECRET", ""),
			ControlURL:     getEnv("SFU_CONTROL_URL", ""),
			InternalToken:  getEnv("SFU_INTERNAL_TOKEN", ""),
			UseMemory:      getEnv("SFU_ADMISSION_LOCAL", "") == "1",
			AllowAnyOrigin: getEnv("SFU_ALLOW_ANY_ORIGIN", "") == "1",
			AllowedOrigins: getEnv("SFU_ALLOWED_ORIGINS", ""),
			Bind:           getEnv("SFU_BIND", "127.0.0.1"),
		},
	}
	cfg.networkErr = ApplyNetwork(&cfg.WebRTC)
	return cfg
}

// NetworkError reports an invalid SFU_NAT_IPS, UDP port, or ICE server
// setting. The process must not listen until this is nil.
func (c *Config) NetworkError() error {
	if c == nil {
		return nil
	}
	return c.networkErr
}

func getEnv(key, defaultValue string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return defaultValue
}

func getEnvInt(key string, defaultValue int) int {
	if value := os.Getenv(key); value != "" {
		if intVal, err := strconv.Atoi(value); err == nil {
			return intVal
		}
	}
	return defaultValue
}
