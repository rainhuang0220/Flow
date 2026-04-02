package sfu

import (
	"sync"

	"github.com/txhy/sfu/internal/config"
	"github.com/txhy/sfu/internal/peer"
	"github.com/txhy/sfu/internal/room"
	"github.com/txhy/sfu/pkg/logger"
)

type SFU struct {
	config   *config.Config
	rooms    *room.Manager
	mu       sync.RWMutex
	peers    map[string]*peer.Peer
}

func New(c *config.Config) *SFU {
	return &SFU{
		config: c,
		rooms:  room.NewManager(c),
		peers:  make(map[string]*peer.Peer),
	}
}

func (s *SFU) GetRoomManager() *room.Manager {
	return s.rooms
}

func (s *SFU) AddPeer(id string, p *peer.Peer) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.peers[id] = p
	logger.Debug("Peer added: %s, total peers: %d", id, len(s.peers))
}

func (s *SFU) RemovePeer(id string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.peers, id)
	logger.Debug("Peer removed: %s, total peers: %d", id, len(s.peers))
}

func (s *SFU) GetPeer(id string) *peer.Peer {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.peers[id]
}

func (s *SFU) GetPeerCount() int {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return len(s.peers)
}

func (s *SFU) Close() {
	s.mu.Lock()
	defer s.mu.Unlock()

	for _, p := range s.peers {
		p.Close()
	}
	s.rooms.Close()

	logger.Info("SFU closed")
}
