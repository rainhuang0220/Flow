package router

import (
	"testing"

	"github.com/pion/rtp"
	"github.com/pion/rtp/codecs"
)

func TestSingleLayerKeepsThePublisherSequence(t *testing.T) {
	var c streamContinuity
	first := videoPacket(10, 90000, 5, 1, true)
	out, ok := c.accept("f", "f", first, true)
	if !ok || out.SequenceNumber != 10 || out.Timestamp != 90000 || &out.Payload[0] != &first.Payload[0] {
		t.Fatalf("first = seq %d ts %d copied %v", out.SequenceNumber, out.Timestamp, ok)
	}
	second := videoPacket(13, 93000, 6, 2, false)
	out, ok = c.accept("f", "f", second, false)
	if !ok || out.SequenceNumber != 13 || out.Timestamp != 93000 {
		t.Fatalf("gap was rewritten: %+v", out.Header)
	}
	late := videoPacket(12, 92000, 6, 2, false)
	if _, ok = c.accept("f", "f", late, false); ok {
		t.Fatal("a late packet was forwarded")
	}
}

func TestLayerSwitchContinuesSequenceTimestampAndPictureID(t *testing.T) {
	var c streamContinuity
	_, _ = c.accept("q", "q", videoPacket(10, 90000, 5, 1, true), true)
	_, _ = c.accept("q", "q", videoPacket(11, 93000, 6, 2, false), false)

	delta := videoPacket(500, 500000, 40, 9, false)
	if _, ok := c.accept("f", "f", delta, false); ok {
		t.Fatal("a non-keyframe switched layers")
	}
	still, ok := c.accept("q", "f", videoPacket(12, 96000, 7, 3, false), false)
	if !ok || still.SequenceNumber != 12 {
		t.Fatal("the current layer stopped while waiting for a keyframe")
	}

	key := videoPacket(500, 500000, 40, 9, true)
	out, ok := c.accept("f", "f", key, true)
	if !ok {
		t.Fatal("keyframe was dropped")
	}
	if out.SequenceNumber != 13 || out.Timestamp != 96001 {
		t.Fatalf("switch header = seq %d ts %d", out.SequenceNumber, out.Timestamp)
	}
	pic, tl0 := mustPicture(t, out.Payload)
	if pic != 8 || tl0 != 4 {
		t.Fatalf("picture id %d tl0 %d, want 8 and 4", pic, tl0)
	}

	next := videoPacket(501, 503000, 41, 10, false)
	out, ok = c.accept("f", "f", next, false)
	if !ok || out.SequenceNumber != 14 || out.Timestamp != 99001 {
		t.Fatalf("following = seq %d ts %d", out.SequenceNumber, out.Timestamp)
	}
	pic, _ = mustPicture(t, out.Payload)
	if pic != 9 {
		t.Fatalf("following picture id %d", pic)
	}
}

func TestSequenceWrapsAcrossASwitch(t *testing.T) {
	var c streamContinuity
	_, _ = c.accept("q", "q", videoPacket(65535, 90, 1, 1, true), true)
	out, ok := c.accept("f", "f", videoPacket(3, 900, 20, 5, true), true)
	if !ok || out.SequenceNumber != 0 {
		t.Fatalf("wrapped seq = %d ok %v", out.SequenceNumber, ok)
	}
}

func TestSevenBitPictureIDStaysSevenBits(t *testing.T) {
	var c streamContinuity
	_, _ = c.accept("q", "q", videoPacketWidth(1, 90, 10, false), true)
	out, ok := c.accept("f", "f", videoPacketWidth(9, 180, 20, false), true)
	if !ok {
		t.Fatal("switch dropped")
	}
	if len(out.Payload) < 3 || out.Payload[2]&0x80 != 0 {
		t.Fatalf("picture id was widened: %x", out.Payload)
	}
	pic, _ := mustPicture(t, out.Payload)
	if pic != 11 {
		t.Fatalf("picture id %d", pic)
	}
}

func videoPacket(seq uint16, ts uint32, pic uint16, tl0 uint8, key bool) *rtp.Packet {
	return video("", seq, ts, pic, tl0, key, true)
}

func videoPacketWidth(seq uint16, ts uint32, pic uint16, wide bool) *rtp.Packet {
	return video("", seq, ts, pic, 0, true, wide)
}

func video(ssrc string, seq uint16, ts uint32, pic uint16, tl0 uint8, key, wide bool) *rtp.Packet {
	frame := byte(0)
	if !key {
		frame = 1
	}
	var payload []byte
	if wide {
		payload = []byte{0x90, 0xC0, byte(0x80 | (pic >> 8)), byte(pic), tl0, frame, 0, 0}
	} else {
		payload = []byte{0x90, 0x80, byte(pic & 0x7F), frame, 0, 0}
	}
	return &rtp.Packet{
		Header:  rtp.Header{Version: 2, SequenceNumber: seq, Timestamp: ts, SSRC: 9},
		Payload: payload,
	}
}

func mustPicture(t *testing.T, payload []byte) (uint16, uint8) {
	t.Helper()
	var parsed codecs.VP8Packet
	if _, err := parsed.Unmarshal(payload); err != nil {
		t.Fatal(err)
	}
	return parsed.PictureID, parsed.TL0PICIDX
}

func TestSubscriberCannotInheritPublisherMID(t *testing.T) {
	// An inactive listener negotiated audio on MID 1, video on MID 2.
	// The publisher negotiated video on MID 1. Its extension IDs are local.
	p := videoPacket(11, 90000, 2, 1, true)
	p.Header.Version = 2
	if err := p.SetExtension(4, []byte("1")); err != nil {
		t.Fatal(err)
	}
	if err := p.SetExtension(3, []byte{0, 9}); err != nil {
		t.Fatal(err)
	}
	clearSourceExtensions(&p.Header)
	raw, err := p.Marshal()
	if err != nil {
		t.Fatal(err)
	}
	var out rtp.Packet
	if err := out.Unmarshal(raw); err != nil {
		t.Fatal(err)
	}
	if out.Extension || out.GetExtension(4) != nil || out.SequenceNumber != 11 || out.Timestamp != 90000 || string(out.Payload) != string(p.Payload) {
		t.Fatalf("unexpected outgoing packet %+v", out.Header)
	}
}
