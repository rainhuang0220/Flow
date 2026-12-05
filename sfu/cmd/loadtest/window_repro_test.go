package main

import (
	"sync"
	"testing"
)

// wirePkt is one RTP packet as the subscriber sees it.
type wirePkt struct {
	seq     uint16
	payload []byte
}

// newWirePkt builds the packet the publisher emits for its ext-th packet.
func newWirePkt(pubIdx uint32, ext uint64) wirePkt {
	payload := make([]byte, payloadBytes)
	encodeTag(payload, pubIdx, ext)
	return wirePkt{seq: uint16(ext), payload: payload}
}

// simPub is a publisher: it hands out packets and records which ones fall
// inside the measurement window.
type simPub struct {
	idx   uint32
	ext   uint64
	armed bool // models the shared "measuring" flag
	win   sendWindow
}

func (p *simPub) publish() wirePkt {
	pk := newWirePkt(p.idx, p.ext)
	if p.armed {
		p.win.arm(p.ext)
	}
	p.ext++
	return pk
}

// simSub is one subscriber counting what it receives from one publisher.
type simSub struct {
	pub *simPub
	m   *pairMeter
}

func newSimSub(pub *simPub) *simSub {
	return &simSub{pub: pub, m: newPairMeter(dedupeSpan)}
}

func (s *simSub) deliver(pk wirePkt) packetClass {
	return s.m.observe(&s.pub.win, s.pub.idx, pk.seq, pk.payload)
}

// deliverAll publishes n packets and hands each to the subscriber right after
// it is published, which is what the in-process SFU does. drop returns true
// for packets the network loses.
func (s *simSub) deliverAll(n int, drop func(ext uint64) bool) {
	for i := 0; i < n; i++ {
		ext := s.pub.ext
		pk := s.pub.publish()
		if drop != nil && drop(ext) {
			continue
		}
		s.deliver(pk)
	}
}

func check(t *testing.T, name string, m *pairMeter, inWindow, dupes, preWindow int64) {
	t.Helper()
	if m.inWindow != inWindow || m.dupes != dupes || m.preWindow != preWindow {
		t.Errorf("%s: inWindow=%d dupes=%d preWindow=%d, want %d/%d/%d",
			name, m.inWindow, m.dupes, m.preWindow, inWindow, dupes, preWindow)
	}
}

func TestShortWindowNoRollover(t *testing.T) {
	pub := &simPub{}
	sub := newSimSub(pub)

	var inFlight []wirePkt
	for i := 0; i < 10; i++ {
		inFlight = append(inFlight, pub.publish())
	}
	pub.armed = true
	for i := 0; i < 90; i++ {
		sub.deliver(pub.publish())
	}
	sub.deliver(inFlight[8])
	sub.deliver(inFlight[9])

	check(t, "short window", sub.m, 90, 0, 2)
	if rate, ok := deliveryRate(sub.m.inWindow, 90); !ok || rate != 100 {
		t.Errorf("short window rate = %v ok=%v, want 100/true", rate, ok)
	}
}

func TestWindowSpanningOneRollover(t *testing.T) {
	pub := &simPub{ext: 65000}
	sub := newSimSub(pub)
	pub.armed = true
	sub.deliverAll(5001, nil) // seq 65000..65535, then 0..4464

	check(t, "one rollover", sub.m, 5001, 0, 0)
}

// TestWindowLongerThanOneSequenceCycle is the F7 reproduction: 70,000 packets
// with no loss at all must count as 70,000, not as one 16-bit cycle.
func TestWindowLongerThanOneSequenceCycle(t *testing.T) {
	pub := &simPub{}
	sub := newSimSub(pub)
	pub.armed = true
	const sent = 70000
	sub.deliverAll(sent, nil)

	check(t, "70k packets", sub.m, sent, 0, 0)
	rate, ok := deliveryRate(sub.m.inWindow, sent)
	if !ok || rate != 100 {
		t.Errorf("70k packets rate = %.2f%% ok=%v, want 100%%/true", rate, ok)
	}
}

func TestWindowSpanningManySequenceCycles(t *testing.T) {
	pub := &simPub{}
	sub := newSimSub(pub)
	pub.armed = true
	const sent = 200000 // just over three 16-bit cycles
	sub.deliverAll(sent, nil)

	check(t, "200k packets", sub.m, sent, 0, 0)
}

func TestReorderAndDuplicatesAroundRollover(t *testing.T) {
	pub := &simPub{ext: 65000}
	sub := newSimSub(pub)
	pub.armed = true
	const n = 5001
	pkts := make([]wirePkt, 0, n)
	for i := 0; i < n; i++ {
		pkts = append(pkts, pub.publish())
	}

	// pkts[i] carries ext 65000+i, so the rollover sits between i=535 and 536.
	var order []int
	for i := 0; i <= 533; i++ {
		order = append(order, i)
	}
	order = append(order, 536, 535, 534) // crossed the rollover backwards
	for i := 537; i <= 4936; i++ {
		order = append(order, i)
	}
	order = append(order, 530, 700) // one duplicate before and one after it
	for i := 4937; i < n; i++ {
		order = append(order, i)
	}
	for _, i := range order {
		sub.deliver(pkts[i])
	}

	check(t, "reorder + duplicates", sub.m, n, 2, 0)
}

func TestPreWindowPacketsAreNotCounted(t *testing.T) {
	pub := &simPub{}
	sub := newSimSub(pub)

	for i := 0; i < 65000; i++ {
		pub.publish() // leaves before the window opens
	}
	pub.armed = true
	sub.deliverAll(5001, nil) // ext 65000..70000

	// Two of the pre-window packets finally land inside the window.
	sub.deliver(newWirePkt(pub.idx, 100))
	sub.deliver(newWirePkt(pub.idx, 64999))

	check(t, "pre-window", sub.m, 5001, 0, 2)
}

func TestDeterministicLossOverManyCycles(t *testing.T) {
	pub := &simPub{}
	sub := newSimSub(pub)
	pub.armed = true
	const sent = 70000
	sub.deliverAll(sent, func(ext uint64) bool { return ext%7 == 3 })

	const dropped = 10000 // ext 3, 10, ... 69996
	check(t, "deterministic loss", sub.m, sent-dropped, 0, 0)
}

func TestPublishersWithIdenticalSequencesStayIndependent(t *testing.T) {
	pubA := &simPub{idx: 0}
	pubB := &simPub{idx: 1}
	subA := newSimSub(pubA)
	subB := newSimSub(pubB)
	pubA.armed, pubB.armed = true, true

	// Both publishers start at sequence 0, so every packet pair is identical
	// on the wire; only the publisher identity separates them.
	for i := 0; i < 1000; i++ {
		subA.deliver(pubA.publish())
		subB.deliver(pubB.publish())
	}

	check(t, "publisher A", subA.m, 1000, 0, 0)
	check(t, "publisher B", subB.m, 1000, 0, 0)
}

// TestConcurrentPublishAndReceive arms the window from one goroutine while
// two others observe the same meter, which is what -race needs to see.
func TestConcurrentPublishAndReceive(t *testing.T) {
	pub := &simPub{}
	m := newPairMeter(dedupeSpan)
	const n = 50000

	ch := make(chan wirePkt, 1024)
	var wg sync.WaitGroup

	wg.Add(1)
	go func() {
		defer wg.Done()
		defer close(ch)
		pub.armed = true
		for i := 0; i < n; i++ {
			ch <- pub.publish()
		}
	}()

	wg.Add(1)
	go func() {
		defer wg.Done()
		for pk := range ch {
			m.observe(&pub.win, pub.idx, pk.seq, pk.payload)
		}
	}()

	wg.Wait()
	if m.inWindow+m.dupes+m.preWindow != n {
		t.Errorf("classified %d packets, want %d", m.inWindow+m.dupes+m.preWindow, n)
	}
}
