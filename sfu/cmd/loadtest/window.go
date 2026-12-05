package main

import "sync"

// sendWindow is the publisher side of the measurement window. It records the
// first and the last RTP sequence number the publisher sent while the window
// was open, and answers whether a sequence belongs to that span.
type sendWindow struct {
	mu  sync.Mutex
	set bool
	lo  uint16
	hi  uint16
}

// arm records seq as sent inside the window. The caller must arm before it
// writes the packet: in-process forwarding can deliver a packet before
// WriteRTP returns, and the receiver would otherwise see a sequence that is
// not in the window yet and drop it.
func (w *sendWindow) arm(seq uint16) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if !w.set {
		w.lo = seq
		w.set = true
	}
	w.hi = seq
}

// contains reports whether seq was sent inside the window.
func (w *sendWindow) contains(seq uint16) bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	return seqInWindow(w.set, w.lo, w.hi, seq)
}

func (w *sendWindow) reset() {
	w.mu.Lock()
	w.set, w.lo, w.hi = false, 0, 0
	w.mu.Unlock()
}

// packetClass is how one received packet relates to the measurement window.
type packetClass int

const (
	classPreWindow packetClass = iota // sent before the window opened
	classDuplicate                    // already counted
	classInWindow                     // counted
)

// pairMeter counts what one subscriber received from one publisher. Every
// publisher has its own meter, so identical sequence numbers coming from
// different publishers stay independent.
type pairMeter struct {
	seen      map[uint16]struct{}
	inWindow  int64
	dupes     int64
	preWindow int64
}

func (m *pairMeter) observe(w *sendWindow, seq uint16) packetClass {
	if !w.contains(seq) {
		m.preWindow++
		return classPreWindow
	}
	if m.seen == nil {
		m.seen = make(map[uint16]struct{})
	}
	if _, dup := m.seen[seq]; dup {
		m.dupes++
		return classDuplicate
	}
	m.seen[seq] = struct{}{}
	m.inWindow++
	return classInWindow
}

// seqInWindow reports whether seq was sent inside the publisher's measurement
// window. lo and hi are inclusive. An unset window accepts nothing, so a
// packet that left before the window opened cannot raise the delivery rate.
func seqInWindow(set bool, lo, hi, seq uint16) bool {
	if !set {
		return false
	}
	if lo <= hi {
		return seq >= lo && seq <= hi
	}
	return seq >= lo || seq <= hi
}

// deliveryRate is distinct in-window packets divided by packets sent in the
// window. A recv count above sent is a raw ratio, not a success rate: ok is
// then false and the caller must not treat rate as a pass.
func deliveryRate(distinct, sent int64) (rate float64, ok bool) {
	if sent <= 0 {
		return 0, false
	}
	rate = 100 * float64(distinct) / float64(sent)
	if distinct > sent {
		return rate, false
	}
	return rate, true
}
