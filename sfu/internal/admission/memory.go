package admission

import (
	"context"
	"strconv"
	"sync"
)

// Memory is the in-process verifier used by tests and by SFU_ADMISSION_LOCAL.
// A ticket that still has a valid signature is rejected once the room is ended
// or the jti has already been consumed.
type Memory struct {
	mu    sync.Mutex
	ended map[string]bool
	used  map[string]struct{}
	gen   map[string]int64
}

func NewMemory() *Memory {
	return &Memory{
		ended: map[string]bool{},
		used:  map[string]struct{}{},
		gen:   map[string]int64{},
	}
}

// End revokes every future ticket for the room, including unexpired ones.
func (m *Memory) End(room string) {
	m.mu.Lock()
	m.ended[room] = true
	m.mu.Unlock()
}

func (m *Memory) Verify(_ context.Context, _ string, c Claims) (Decision, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.ended[c.Room] {
		return Decision{}, ErrEnded
	}
	if _, ok := m.used[c.JTI]; ok {
		return Decision{}, ErrReplay
	}
	m.used[c.JTI] = struct{}{}
	key := c.Room + ":" + strconv.FormatInt(c.PID, 10)
	m.gen[key]++
	return Decision{Gen: m.gen[key]}, nil
}
