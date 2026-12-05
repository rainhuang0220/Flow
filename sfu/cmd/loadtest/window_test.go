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
