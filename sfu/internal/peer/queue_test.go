package peer

import (
	"errors"
	"testing"

	"github.com/txhy/sfu/internal/config"
)

func TestTrySendRawReportsAFullQueueAndSendRawStillDrops(t *testing.T) {
	p, err := NewPeer("peer-q", "room", "q", &config.DefaultConfig().WebRTC, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { p.Close() })

	filler := []byte("x")
	for i := 0; i < 256; i++ {
		if err := p.TrySendRaw(filler); err != nil {
			t.Fatalf("enqueue %d: %v", i, err)
		}
	}
	if err := p.TrySendRaw(filler); !errors.Is(err, ErrQueueFull) {
		t.Fatalf("full queue = %v, want ErrQueueFull", err)
	}
	if err := p.SendRaw([]byte("y")); err != nil {
		t.Fatalf("SendRaw on a full queue = %v, want nil", err)
	}
	n := 0
	for {
		select {
		case got := <-p.SendChan():
			n++
			if string(got) == "y" {
				t.Fatal("SendRaw queued a byte after the queue was full")
			}
		default:
			if n != 256 {
				t.Fatalf("queued %d, want 256", n)
			}
			return
		}
	}
}
