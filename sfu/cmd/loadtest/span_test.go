package main

import (
	"math"
	"testing"
)

// The report must quote the capacity the bitmap really occupies: a span that
// is not a multiple of 64 is rounded up to a whole word.
func TestDedupeCapacityMatchesAllocation(t *testing.T) {
	for _, span := range []uint64{minDedupeSpan, 100, 128, 1000, 16384, maxDedupeSpan} {
		b := newSlidingBitmap(span)
		if got, want := b.bytes(), dedupeBytes(span); got != want {
			t.Errorf("span %d: %d bytes allocated, the report quotes %d", span, got, want)
		}
		if got, want := b.size(), dedupeBits(span); got != want {
			t.Errorf("span %d: %d bits allocated, the report quotes %d", span, got, want)
		}
		if b.size() < span || b.size()-span >= 64 {
			t.Errorf("span %d: %d bits allocated, want between %d and %d", span, b.size(), span, span+63)
		}
	}
	if got := dedupeBytes(100); got != 16 {
		t.Errorf("dedupeBytes(100) = %d, want 16: span/8 under-reports by a word", got)
	}
}

// The bounds exist because dedupeWords wraps to zero near 2^64, which would
// allocate an empty bitmap and panic on the first packet.
func TestHugeSpanWouldAllocateNothing(t *testing.T) {
	const span = uint64(math.MaxUint64)
	if validDedupeSpan(span) {
		t.Fatal("a span that allocates nothing was accepted")
	}
	if got := dedupeWords(span); got != 0 {
		t.Fatalf("dedupeWords(%d) = %d, want the wrap to 0 that the upper bound prevents", span, got)
	}
}

func TestDedupeSpanBounds(t *testing.T) {
	if minDedupeSpan%64 != 0 || maxDedupeSpan%64 != 0 {
		t.Errorf("bounds %d/%d are not whole words", minDedupeSpan, maxDedupeSpan)
	}
	for _, span := range []uint64{minDedupeSpan, 100, 16384, maxDedupeSpan} {
		if !validDedupeSpan(span) {
			t.Errorf("span %d was rejected", span)
		}
	}
	for _, span := range []uint64{0, 1, minDedupeSpan - 1, maxDedupeSpan + 1, math.MaxUint64} {
		if validDedupeSpan(span) {
			t.Errorf("span %d was accepted", span)
		}
	}
}
