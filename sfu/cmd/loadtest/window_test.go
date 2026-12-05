package main

import "testing"

func TestDeliveryRateDoesNotTreatSurplusAsSuccess(t *testing.T) {
	rate, ok := deliveryRate(10003, 10000)
	if ok {
		t.Fatal("a count above sent was treated as a success rate")
	}
	if rate <= 100 {
		t.Fatalf("raw ratio = %v, want the unbounded value", rate)
	}

	rate, ok = deliveryRate(9900, 10000)
	if !ok || rate < 99 || rate > 100 {
		t.Fatalf("in-window rate = %v ok=%v", rate, ok)
	}

	if _, ok := deliveryRate(0, 0); ok {
		t.Fatal("empty window reported a success rate")
	}
}

func TestTagRoundTrip(t *testing.T) {
	payload := make([]byte, payloadBytes)
	encodeTag(payload, 7, 1<<40+12345)
	pub, ext, ok := decodeTag(payload)
	if !ok || pub != 7 || ext != 1<<40+12345 {
		t.Fatalf("decodeTag = %d/%d/%v", pub, ext, ok)
	}

	if _, _, ok := decodeTag(payload[:tagLen-1]); ok {
		t.Error("a short payload was accepted as tagged")
	}
	plain := make([]byte, payloadBytes)
	if _, _, ok := decodeTag(plain); ok {
		t.Error("an untagged payload was accepted as tagged")
	}
}

// A packet is only trusted when its tag, its sequence number and the
// publisher it arrived from all agree.
func TestUntrustedPacketsAreRejected(t *testing.T) {
	pub := &simPub{idx: 3}
	sub := newSimSub(pub)
	pub.armed = true
	for i := 0; i < 100; i++ {
		sub.deliver(pub.publish())
	}
	const inWindow = 100

	untagged := wirePkt{seq: 100, payload: make([]byte, payloadBytes)}
	if got := sub.deliver(untagged); got != classCorrupt {
		t.Errorf("untagged payload = %v, want classCorrupt", got)
	}

	// The tag claims index 200 but the packet arrived as sequence 101.
	forged := newWirePkt(3, 200)
	forged.seq = 101
	if got := sub.deliver(forged); got != classCorrupt {
		t.Errorf("tag/sequence mismatch = %v, want classCorrupt", got)
	}

	// The tag claims an index this publisher has not reached yet.
	future := newWirePkt(3, 5000)
	if got := sub.deliver(future); got != classCorrupt {
		t.Errorf("index above the window = %v, want classCorrupt", got)
	}

	foreign := newWirePkt(4, 101)
	if got := sub.deliver(foreign); got != classMisattributed {
		t.Errorf("packet from another publisher = %v, want classMisattributed", got)
	}

	if sub.m.inWindow != inWindow {
		t.Errorf("inWindow = %d, want %d: a rejected packet was counted", sub.m.inWindow, inWindow)
	}
	if sub.m.corrupt != 3 || sub.m.misattributed != 1 {
		t.Errorf("corrupt=%d misattributed=%d, want 3/1", sub.m.corrupt, sub.m.misattributed)
	}
}

// The duplicate detector keeps a fixed amount of memory, so a measurement of
// any length costs the same.
func TestSlidingBitmapIsBounded(t *testing.T) {
	const span = 1024
	b := newSlidingBitmap(span)
	if got := len(b.bits) * 8; got != span/8 {
		t.Fatalf("bitmap uses %d bytes, want %d", got, span/8)
	}

	for i := uint64(0); i < 10; i++ {
		if seen, late := b.mark(i); seen || late {
			t.Fatalf("mark(%d) = seen %v late %v", i, seen, late)
		}
	}
	if seen, _ := b.mark(5); !seen {
		t.Error("a repeated index was not seen as a duplicate")
	}

	// Jump far ahead: memory must not grow and the old history is dropped.
	before := len(b.bits)
	if seen, late := b.mark(1 << 20); seen || late {
		t.Fatalf("far jump = seen %v late %v", seen, late)
	}
	if len(b.bits) != before {
		t.Errorf("bitmap grew from %d to %d words", before, len(b.bits))
	}
	if _, late := b.mark(1<<20 - span - 1); !late {
		t.Error("an index behind the span was not reported as too late")
	}
	if seen, _ := b.mark(1 << 20); !seen {
		t.Error("the newest index was not remembered after a jump")
	}
}

// TestSlidingBitmapKeepsRecentHistory pins the shift arithmetic: the bitmap
// must keep exactly the last span indexes, whether it advances one index at a
// time or jumps by a whole-word plus partial-bit shift.
func TestSlidingBitmapKeepsRecentHistory(t *testing.T) {
	b := newSlidingBitmap(256)
	for i := uint64(0); i < 300; i++ {
		if seen, late := b.mark(i); seen || late {
			t.Fatalf("mark(%d) = seen %v late %v, want a new index", i, seen, late)
		}
	}
	for i := uint64(44); i <= 299; i++ {
		if seen, late := b.mark(i); !seen || late {
			t.Fatalf("mark(%d) = seen %v late %v, want a duplicate", i, seen, late)
		}
	}
	if _, late := b.mark(43); !late {
		t.Error("mark(43) should have fallen behind the span")
	}

	j := newSlidingBitmap(256)
	for i := uint64(0); i < 256; i++ {
		if seen, late := j.mark(i); seen || late {
			t.Fatalf("mark(%d) = seen %v late %v, want a new index", i, seen, late)
		}
	}
	// Drops 245 indexes: 3 whole words plus 53 bits.
	if seen, late := j.mark(500); seen || late {
		t.Fatalf("mark(500) = seen %v late %v, want a new index", seen, late)
	}
	for i := uint64(245); i <= 255; i++ {
		if seen, late := j.mark(i); !seen || late {
			t.Fatalf("mark(%d) = seen %v late %v, want a duplicate", i, seen, late)
		}
	}
	if _, late := j.mark(244); !late {
		t.Error("mark(244) should have fallen behind the span")
	}
}

// The first packet a subscriber sees is not necessarily the lowest one it
// will ever see. Anchoring the bitmap at that packet would make every
// earlier packet look too late, even when it is only a few indexes behind.
func TestBitmapInitialOutOfOrder(t *testing.T) {
	b := newSlidingBitmap(256)
	if seen, late := b.mark(102); seen || late {
		t.Fatalf("mark(102) = seen %v late %v, want a new index", seen, late)
	}
	for _, ext := range []uint64{100, 101} {
		if seen, late := b.mark(ext); seen || late {
			t.Errorf("mark(%d) = seen %v late %v, want a new index", ext, seen, late)
		}
	}
}

// The lower bound is computed by subtracting from the first index seen, so
// it must clamp at zero instead of wrapping around.
func TestBitmapLowerBoundNearZero(t *testing.T) {
	b := newSlidingBitmap(256)
	if seen, late := b.mark(5); seen || late {
		t.Fatalf("mark(5) = seen %v late %v, want a new index", seen, late)
	}
	if b.base != 0 {
		t.Fatalf("base = %d, want 0: the lower bound wrapped around", b.base)
	}
	for i := uint64(0); i < 5; i++ {
		if seen, late := b.mark(i); seen || late {
			t.Errorf("mark(%d) = seen %v late %v, want a new index", i, seen, late)
		}
	}
	if seen, _ := b.mark(5); !seen {
		t.Error("mark(5) should be a duplicate")
	}
}

// Exactly span-1 behind the first index seen is still classifiable; one more
// than that is not.
func TestBitmapLateBoundaryFromFirstObservation(t *testing.T) {
	const span = 256
	b := newSlidingBitmap(span)
	if seen, late := b.mark(1000); seen || late {
		t.Fatalf("mark(1000) = seen %v late %v, want a new index", seen, late)
	}
	if seen, late := b.mark(1000 - (span - 1)); seen || late {
		t.Errorf("mark(%d) = seen %v late %v, want a new index", 1000-(span-1), seen, late)
	}
	if _, late := b.mark(1000 - span); !late {
		t.Errorf("mark(%d) should have fallen behind the span", 1000-span)
	}
}

func TestBitmapDuplicatesAfterInitialOutOfOrder(t *testing.T) {
	b := newSlidingBitmap(256)
	b.mark(102)
	b.mark(100)
	b.mark(101)
	for _, ext := range []uint64{100, 101, 102} {
		if seen, late := b.mark(ext); !seen || late {
			t.Errorf("mark(%d) = seen %v late %v, want a duplicate", ext, seen, late)
		}
	}
}

// After the initial reorder the bitmap must still slide normally and keep
// exactly the last span indexes.
func TestBitmapSlidesAfterInitialOutOfOrder(t *testing.T) {
	const span = 256
	b := newSlidingBitmap(span)
	for _, ext := range []uint64{102, 100, 101} {
		if seen, late := b.mark(ext); seen || late {
			t.Fatalf("mark(%d) = seen %v late %v, want a new index", ext, seen, late)
		}
	}
	for i := uint64(103); i < 400; i++ {
		if seen, late := b.mark(i); seen || late {
			t.Fatalf("mark(%d) = seen %v late %v, want a new index", i, seen, late)
		}
	}
	for i := uint64(400 - span); i < 400; i++ {
		if seen, late := b.mark(i); !seen || late {
			t.Fatalf("mark(%d) = seen %v late %v, want a duplicate", i, seen, late)
		}
	}
	if _, late := b.mark(400 - span - 1); !late {
		t.Error("an index behind the span was not reported as too late")
	}
}

// The same boundary through the meter: a packet that left before the first
// one this subscriber saw is still in-window and still inside the span.
func TestMeterCountsPacketsArrivingBeforeTheFirstObserved(t *testing.T) {
	pub := &simPub{ext: 100}
	sub := newSimSub(pub)
	pub.armed = true
	const n = 100
	pkts := make([]wirePkt, 0, n)
	for i := 0; i < n; i++ {
		pkts = append(pkts, pub.publish())
	}

	// Index 2 (ext 102) lands first; 0 and 1 are still in flight.
	order := []int{2, 0, 1}
	for i := 3; i < n; i++ {
		order = append(order, i)
	}
	for _, i := range order {
		sub.deliver(pkts[i])
	}

	if sub.m.inWindow != n {
		t.Errorf("inWindow = %d, want %d", sub.m.inWindow, n)
	}
	if sub.m.tooLate != 0 {
		t.Errorf("tooLate = %d, want 0: an in-window packet was called too late", sub.m.tooLate)
	}
	if sub.m.dupes != 0 {
		t.Errorf("dupes = %d, want 0", sub.m.dupes)
	}
}

// A packet behind the span cannot be told from a duplicate, so it is counted
// as too late rather than guessed at.
func TestPacketsBehindTheSpanAreNotCounted(t *testing.T) {
	pub := &simPub{}
	sub := &simSub{pub: pub, m: newPairMeter(64)}
	pub.armed = true
	for i := 0; i < 1000; i++ {
		sub.deliver(pub.publish())
	}
	const inWindow = 1000

	sub.deliver(newWirePkt(pub.idx, 1)) // 999 packets behind the newest seen

	if sub.m.inWindow != inWindow {
		t.Errorf("inWindow = %d, want %d", sub.m.inWindow, inWindow)
	}
	if sub.m.tooLate != 1 {
		t.Errorf("tooLate = %d, want 1", sub.m.tooLate)
	}
	if sub.m.dupes != 0 {
		t.Errorf("dupes = %d, want 0: an unclassifiable packet was booked as a duplicate", sub.m.dupes)
	}
}

// A write that returned an error may or may not have reached some
// subscribers, so the numerator and the denominator stop describing the same
// set of packets and the rate cannot be read as a delivery rate.
func TestSendFailureInvalidatesTheRun(t *testing.T) {
	if measurementIsTrustworthy(0, 0, 0, 1) {
		t.Fatal("a run with a failed in-window write was called trustworthy")
	}
	if !measurementIsTrustworthy(0, 0, 0, 0) {
		t.Fatal("a clean run was called untrustworthy")
	}
	for _, c := range []struct{ late, bad, wrong int64 }{{1, 0, 0}, {0, 1, 0}, {0, 0, 1}} {
		if measurementIsTrustworthy(c.late, c.bad, c.wrong, 0) {
			t.Errorf("an unclassifiable packet (%d/%d/%d) was called trustworthy", c.late, c.bad, c.wrong)
		}
	}
}

// The window is armed before the packet is written, so an index whose write
// failed is still inside [lo, hi]: a packet claiming it is counted in the
// numerator while the denominator only counts successful writes.
func TestArmedButUnwrittenIndexStaysInsideTheWindow(t *testing.T) {
	pub := &simPub{idx: 1}
	pub.win.arm(10)
	pub.win.arm(11) // the write of 11 failed
	sub := newSimSub(pub)
	if got := sub.deliver(newWirePkt(1, 11)); got != classInWindow {
		t.Fatalf("index 11 = %v, want classInWindow: the window cannot tell it was never written", got)
	}
}
