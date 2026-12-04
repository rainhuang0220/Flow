package main

import "testing"

func TestSeqInWindow(t *testing.T) {
	if seqInWindow(false, 0, 0, 0) {
		t.Fatal("an unset window accepted a packet")
	}
	cases := []struct {
		lo, hi, seq uint16
		want        bool
	}{
		{10, 20, 9, false},
		{10, 20, 10, true},
		{10, 20, 20, true},
		{10, 20, 21, false},
		{65530, 5, 65535, true},
		{65530, 5, 3, true},
		{65530, 5, 6, false},
		{65530, 5, 100, false},
	}
	for _, tc := range cases {
		got := seqInWindow(true, tc.lo, tc.hi, tc.seq)
		if got != tc.want {
			t.Errorf("seq %d in [%d,%d] = %v, want %v", tc.seq, tc.lo, tc.hi, got, tc.want)
		}
	}
}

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
