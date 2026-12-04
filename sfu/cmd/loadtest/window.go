package main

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
