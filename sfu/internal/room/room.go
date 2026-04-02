package room

import (
	"context"
	"encoding/json"
	"sync"
	"sync/atomic"
	"time"

	"github.com/google/uuid"
	"github.com/txhy/sfu/internal/config"
	"github.com/txhy/sfu/internal/peer"
	"github.com/txhy/sfu/internal/router"
	"github.com/txhy/sfu/pkg/logger"
	"github.com/txhy/sfu/pkg/redis"
)

type Room struct {
	ID           string
	Name         string
	Router       *router.Router
	config       *config.RoomConfig
	webrtcConfig *config.WebRTCConfig
	mu           sync.RWMutex
	participants map[string]*Participant
	createdAt    time.Time
	lastActiveAt time.Time
	isClosed     int32
	ctx          context.Context
	cancel       context.CancelFunc
	pubsub       *redis.Client
}

type Participant struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Joined bool   `json:"joined"`
}

func NewRoom(id, name string, cfg *config.Config, pubsub *redis.Client) *Room {
	ctx, cancel := context.WithCancel(context.Background())

	return &Room{
		ID:           id,
		Name:         name,
		Router:       router.NewRouter(id, &cfg.WebRTC),
		config:       &cfg.Room,
		webrtcConfig: &cfg.WebRTC,
		participants: make(map[string]*Participant),
		createdAt:    time.Now(),
		lastActiveAt: time.Now(),
		ctx:          ctx,
		cancel:       cancel,
		pubsub:       pubsub,
	}
}

func (r *Room) AddParticipant(p *peer.Peer) error {
	r.mu.Lock()
	defer r.mu.Unlock()

	if atomic.LoadInt32(&r.isClosed) == 1 {
		return ErrRoomClosed
	}

	if len(r.participants) >= r.config.MaxParticipants {
		return ErrRoomFull
	}

	participant := &Participant{
		ID:     p.ID,
		Name:   p.Name,
		Joined: true,
	}

	r.participants[p.ID] = participant
	r.Router.AddPeer(p)
	r.lastActiveAt = time.Now()

	logger.Info("Room %s: participant %s (%s) joined, total: %d",
		r.ID, p.Name, p.ID, len(r.participants))

	return nil
}

func (r *Room) RemoveParticipant(pid string) {
	r.mu.Lock()
	defer r.mu.Unlock()

	p, ok := r.participants[pid]
	if !ok {
		return
	}

	delete(r.participants, pid)
	r.Router.RemovePeer(pid)

	logger.Info("Room %s: participant %s (%s) left, total: %d",
		r.ID, p.Name, pid, len(r.participants))
}

func (r *Room) GetParticipants() []*Participant {
	r.mu.RLock()
	defer r.mu.RUnlock()

	participants := make([]*Participant, 0, len(r.participants))
	for _, p := range r.participants {
		participants = append(participants, p)
	}
	return participants
}

func (r *Room) GetParticipantCount() int {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return len(r.participants)
}

func (r *Room) Close() {
	if !atomic.CompareAndSwapInt32(&r.isClosed, 0, 1) {
		return
	}

	r.cancel()
	r.Router.Close()

	logger.Info("Room %s closed", r.ID)
}

func (r *Room) IsClosed() bool {
	return atomic.LoadInt32(&r.isClosed) == 1
}

func (r *Room) idleChecker() {
	ticker := time.NewTicker(time.Minute)
	defer ticker.Stop()

	for {
		select {
		case <-r.ctx.Done():
			return
		case <-ticker.C:
			r.mu.RLock()
			idleDuration := time.Since(r.lastActiveAt)
			participantCount := len(r.participants)
			r.mu.RUnlock()

			if idleDuration > time.Duration(r.config.IdleTimeoutSec)*time.Second && participantCount == 0 {
				logger.Info("Room %s idle timeout, closing", r.ID)
				r.Close()
				return
			}
		}
	}
}

func (r *Room) broadcastParticipantEvent(event string, data interface{}) error {
	msg := map[string]interface{}{
		"type":   "participant",
		"event":  event,
		"room_id": r.ID,
		"data":   data,
	}

	if r.pubsub != nil {
		channel := "room:" + r.ID
		return r.pubsub.Publish(channel, msg)
	}

	return nil
}

func (r *Room) UpdateActivity() {
	atomic.StoreInt64((*int64)(&r.lastActiveAt), time.Now().UnixNano())
}

func (r *Room) BroadcastParticipant(msgType string, data interface{}) {
	r.Router.Broadcast("", msgType, data)
}
