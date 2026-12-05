package main

import "sync"

// dedupeSpan is how many packets back the duplicate detector can see. It
// bounds memory: every (subscriber, publisher) pair owns one bitmap of
// dedupeSpan bits, and that cost does not grow with the length of the
// measurement. A packet that arrives more than dedupeSpan packets behind the
// newest one seen cannot be told apart from a duplicate, so it is reported
// as too late instead of being counted.
var dedupeSpan uint64 = 16384

const (
	// minDedupeSpan keeps the bitmap at least one word wide.
	minDedupeSpan = 64
	// maxDedupeSpan is 2^24 packets: about 3.9 days of history at the 20 ms
	// packet interval, and 2 MiB per pair. That is far beyond any plausible
	// late arrival, and it keeps dedupeWords and the reported byte counts
	// nowhere near overflowing.
	maxDedupeSpan = 1 << 24
)

// sendWindow is the publisher side of the measurement window. It records the
// first and the last packet index the publisher sent while the window was
// open. Indexes are 64-bit counters, so the window can span any number of
// 16-bit sequence rollovers.
type sendWindow struct {
	mu  sync.Mutex
	set bool
	lo  uint64
	hi  uint64
}

// arm records ext as sent inside the window. The caller must arm before it
// writes the packet: in-process forwarding can deliver a packet before
// WriteRTP returns, and the receiver would otherwise see an index that is not
// in the window yet and drop it.
func (w *sendWindow) arm(ext uint64) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if !w.set {
		w.lo = ext
		w.set = true
	}
	w.hi = ext
}

// bounds returns the window as [lo, hi], both inclusive.
func (w *sendWindow) bounds() (set bool, lo, hi uint64) {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.set, w.lo, w.hi
}

func (w *sendWindow) reset() {
	w.mu.Lock()
	w.set, w.lo, w.hi = false, 0, 0
	w.mu.Unlock()
}

// slidingBitmap remembers which packet indexes were already counted, over a
// fixed span ending at the newest index seen. Memory is size/8 bytes and is
// allocated once.
type slidingBitmap struct {
	bits []uint64
	base uint64 // packet index of bit 0
	set  bool
}

func newSlidingBitmap(size uint64) *slidingBitmap {
	return &slidingBitmap{bits: make([]uint64, dedupeWords(size))}
}

// dedupeWords is how many 64-bit words a span of size packets occupies.
func dedupeWords(size uint64) uint64 { return (size + 63) / 64 }

// dedupeBits is the capacity a span of size packets actually occupies once
// it is rounded up to whole words.
func dedupeBits(size uint64) uint64 { return dedupeWords(size) * 64 }

// dedupeBytes is the memory one pair occupies for a requested span. A span
// that is not a multiple of 64 rounds up to a whole word, so this is what the
// report must quote rather than size/8.
func dedupeBytes(size uint64) uint64 { return dedupeWords(size) * 8 }

// validDedupeSpan reports whether a requested span can be allocated and
// classified safely. The upper bound exists because dedupeWords wraps to zero
// near 2^64, and because a span far beyond any plausible late arrival is
// memory with no measurement value.
func validDedupeSpan(span uint64) bool {
	return span >= minDedupeSpan && span <= maxDedupeSpan
}

func (b *slidingBitmap) size() uint64 { return uint64(len(b.bits)) * 64 }

// bytes is the memory this bitmap actually occupies.
func (b *slidingBitmap) bytes() uint64 { return uint64(len(b.bits)) * 8 }

// initialBase is the lowest index the bitmap can still classify when ext is
// the first index it ever sees. The first packet to arrive is not necessarily
// the lowest one the subscriber will ever receive, so the whole span below it
// has to be made available; anchoring at ext itself would call every earlier
// packet too late. It clamps at zero rather than wrapping around.
func initialBase(ext, size uint64) uint64 {
	if size == 0 || ext < size-1 {
		return 0
	}
	return ext - (size - 1)
}

// mark records ext. seen reports that ext was already counted; tooLate
// reports that ext fell behind the span and could not be classified.
func (b *slidingBitmap) mark(ext uint64) (seen, tooLate bool) {
	if b.set && ext < b.base {
		return false, true
	}
	if !b.set {
		b.set = true
		b.base = initialBase(ext, b.size())
		clear(b.bits)
	} else if off := ext - b.base; off >= b.size() {
		b.advance(off - (b.size() - 1))
	}
	off := ext - b.base
	word, bit := off/64, off%64
	mask := uint64(1) << bit
	if b.bits[word]&mask != 0 {
		return true, false
	}
	b.bits[word] |= mask
	return false, false
}

// advance drops the oldest shift indexes so the bitmap ends at the newest
// index seen.
func (b *slidingBitmap) advance(shift uint64) {
	if shift >= b.size() {
		clear(b.bits)
		b.base += shift
		return
	}
	words := uint64(len(b.bits))
	wordShift, bitShift := shift/64, shift%64
	if wordShift > 0 {
		copy(b.bits, b.bits[wordShift:])
		for i := words - wordShift; i < words; i++ {
			b.bits[i] = 0
		}
	}
	if bitShift > 0 {
		for i := uint64(0); i < words-1; i++ {
			b.bits[i] = b.bits[i]>>bitShift | b.bits[i+1]<<(64-bitShift)
		}
		b.bits[words-1] >>= bitShift
	}
	b.base += shift
}

// packetClass is how one received packet relates to the measurement window.
type packetClass int

const (
	classPreWindow     packetClass = iota // sent before the window opened
	classDuplicate                        // already counted
	classTooLate                          // behind the dedupe span, unclassifiable
	classCorrupt                          // the tag does not describe this packet
	classMisattributed                    // the tag names another publisher
	classInWindow                         // counted
)

// pairMeter counts what one subscriber received from one publisher. Every
// publisher has its own meter, so identical sequence numbers coming from
// different publishers stay independent.
type pairMeter struct {
	dedupe *slidingBitmap

	inWindow      int64
	dupes         int64
	tooLate       int64
	preWindow     int64
	corrupt       int64
	misattributed int64
}

func newPairMeter(span uint64) *pairMeter {
	return &pairMeter{dedupe: newSlidingBitmap(span)}
}

// observe classifies one received packet. wantPub is the publisher this
// subscriber believes the track belongs to, and seq is the RTP sequence
// number the packet arrived with.
func (m *pairMeter) observe(w *sendWindow, wantPub uint32, seq uint16, payload []byte) packetClass {
	pubIdx, ext, ok := decodeTag(payload)
	if !ok {
		m.corrupt++
		return classCorrupt
	}
	if pubIdx != wantPub {
		m.misattributed++
		return classMisattributed
	}
	// The publisher derives both the sequence number and the tag from the
	// same counter, so a mismatch means the payload is not this packet.
	if uint16(ext) != seq {
		m.corrupt++
		return classCorrupt
	}
	set, lo, hi := w.bounds()
	if !set || ext < lo {
		m.preWindow++
		return classPreWindow
	}
	// The window is armed before a packet is written, so an index above hi
	// cannot have been sent by this publisher.
	if ext > hi {
		m.corrupt++
		return classCorrupt
	}
	seen, tooLate := m.dedupe.mark(ext)
	if tooLate {
		m.tooLate++
		return classTooLate
	}
	if seen {
		m.dupes++
		return classDuplicate
	}
	m.inWindow++
	return classInWindow
}

// measurementIsTrustworthy reports whether the counters describe a run whose
// delivery rate can be read as a delivery rate. A packet that could not be
// classified leaves the numerator unknown. A write that returned an error was
// armed inside the window but is not in the denominator, and it may or may
// not have reached some subscribers, so the two sides stop describing the
// same set of packets.
func measurementIsTrustworthy(tooLate, corrupt, misattributed, sendFailed int64) bool {
	return tooLate == 0 && corrupt == 0 && misattributed == 0 && sendFailed == 0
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
