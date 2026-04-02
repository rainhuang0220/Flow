package room

import (
	"errors"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/txhy/sfu/internal/config"
	"github.com/txhy/sfu/pkg/logger"
	"github.com/txhy/sfu/pkg/redis"
)

var (
	ErrRoomNotFound = errors.New("room not found")
	ErrRoomFull     = errors.New("room is full")
	ErrRoomClosed   = errors.New("room is closed")
)

type Manager struct {
	config *config.Config
	mu     sync.RWMutex
	rooms  map[string]*Room
	pubsub *redis.Client
}

func NewManager(cfg *config.Config) *Manager {
	m := &Manager{
		config: cfg,
		rooms:  make(map[string]*Room),
	}

	if cfg.Redis.Host != "" {
		client, err := redis.NewClient(
			cfg.Redis.Host,
			cfg.Redis.Port,
			cfg.Redis.Password,
			cfg.Redis.DB,
		)
		if err != nil {
			logger.Warn("Redis connection failed, running without Redis: %v", err)
		} else {
			m.pubsub = client
		}
	}

	go m.cleanupLoop()

	return m
}

func (m *Manager) CreateRoom(name string) (*Room, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	if len(m.rooms) >= m.config.Room.MaxRooms {
		return nil, errors.New("max rooms limit reached")
	}

	roomID := generateRoomID()
	room := NewRoom(roomID, name, m.config, m.pubsub)
	m.rooms[roomID] = room

	logger.Info("Room created: %s (%s), total rooms: %d", name, roomID, len(m.rooms))

	return room, nil
}

func (m *Manager) GetOrCreateRoom(roomID, name string) (*Room, error) {
	m.mu.RLock()
	room, exists := m.rooms[roomID]
	m.mu.RUnlock()

	if exists {
		if room.IsClosed() {
			return nil, ErrRoomClosed
		}
		return room, nil
	}

	m.mu.Lock()
	defer m.mu.Unlock()

	if room, exists = m.rooms[roomID]; exists {
		if room.IsClosed() {
			return nil, ErrRoomClosed
		}
		return room, nil
	}

	if len(m.rooms) >= m.config.Room.MaxRooms {
		return nil, errors.New("max rooms limit reached")
	}

	room = NewRoom(roomID, name, m.config, m.pubsub)
	m.rooms[roomID] = room

	logger.Info("Room created: %s (%s), total rooms: %d", name, roomID, len(m.rooms))

	return room, nil
}

func (m *Manager) GetRoom(roomID string) (*Room, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	room, exists := m.rooms[roomID]
	if !exists {
		return nil, ErrRoomNotFound
	}

	if room.IsClosed() {
		return nil, ErrRoomClosed
	}

	return room, nil
}

func (m *Manager) CloseRoom(roomID string) error {
	m.mu.Lock()
	defer m.mu.Unlock()

	room, exists := m.rooms[roomID]
	if !exists {
		return ErrRoomNotFound
	}

	room.Close()
	delete(m.rooms, roomID)

	logger.Info("Room %s closed, total rooms: %d", roomID, len(m.rooms))

	return nil
}

func (m *Manager) ListRooms() []*Room {
	m.mu.RLock()
	defer m.mu.RUnlock()

	rooms := make([]*Room, 0, len(m.rooms))
	for _, room := range m.rooms {
		if !room.IsClosed() {
			rooms = append(rooms, room)
		}
	}
	return rooms
}

func (m *Manager) cleanupLoop() {
	ticker := time.NewTicker(5 * time.Minute)
	defer ticker.Stop()

	for range ticker.C {
		m.mu.Lock()
		for roomID, room := range m.rooms {
			if room.IsClosed() {
				delete(m.rooms, roomID)
				logger.Debug("Cleaned up closed room: %s", roomID)
			}
		}
		m.mu.Unlock()
	}
}

func (m *Manager) Close() {
	m.mu.Lock()
	defer m.mu.Unlock()

	for _, room := range m.rooms {
		room.Close()
	}

	if m.pubsub != nil {
		m.pubsub.Close()
	}

	logger.Info("Room manager closed")
}

func generateRoomID() string {
	id := uuid.New().String()
	return id[:8]
}
