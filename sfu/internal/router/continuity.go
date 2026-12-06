package router

import (
	"sync"

	"github.com/pion/rtp"
	"github.com/pion/rtp/codecs"
)

// streamContinuity makes one subscriber see one sequence, one timestamp
// clock and, for VP8, one picture-id space, whichever layer is feeding it.
//
// Pion's TrackLocalStaticRTP already rewrites SSRC and payload type. This
// does not do that again. A layer that has never been switched away from is
// forwarded unchanged, so a single-layer room keeps the publisher's sequence
// numbers. That is what the loadtest tag checks.
type streamContinuity struct {
	mu sync.Mutex

	layer      string
	lastInSeq  uint16
	lastOutSeq uint16
	lastInTS   uint32
	lastOutTS  uint32
	seqShift   uint16
	tsShift    uint32

	havePic    bool
	picWide    bool
	lastInPic  uint16
	lastOutPic uint16
	picShift   uint16

	haveTL0    bool
	lastInTL0  uint8
	lastOutTL0 uint8
	tl0Shift   uint8
}

// accept decides whether this packet is forwarded and returns the packet to
// write. The returned packet is the input when nothing has to be rewritten.
// keyStart is true for a VP8 keyframe at the start of a partition. Other
// codecs pass true so a switch is not stuck waiting for a header this SFU
// does not parse. The measured screen-share codec is VP8.
func (c *streamContinuity) accept(layer, wanted string, in *rtp.Packet, keyStart bool) (*rtp.Packet, bool) {
	if in == nil {
		return nil, false
	}
	c.mu.Lock()
	defer c.mu.Unlock()

	if c.layer == "" {
		c.prime(layer, in)
		return in, true
	}
	if layer != c.layer && layer != wanted {
		return nil, false
	}
	if layer != c.layer {
		if !keyStart {
			return nil, false
		}
		c.retarget(layer, in)
	} else if !seqAhead(in.SequenceNumber, c.lastInSeq) {
		return nil, false
	}

	outSeq := in.SequenceNumber + c.seqShift
	outTS := in.Timestamp + c.tsShift
	c.lastInSeq = in.SequenceNumber
	c.lastOutSeq = outSeq
	c.lastInTS = in.Timestamp
	c.lastOutTS = outTS
	payload, pic, tl0, rewrite := c.payload(in.Payload)
	c.trackPicture(in.Payload, pic, tl0, rewrite)
	if !rewrite && c.seqShift == 0 && c.tsShift == 0 {
		return in, true
	}
	out := in.Clone()
	out.SequenceNumber = outSeq
	out.Timestamp = outTS
	if rewrite {
		out.Payload = payload
	}
	return out, true
}

func (c *streamContinuity) prime(layer string, in *rtp.Packet) {
	c.layer = layer
	c.lastInSeq = in.SequenceNumber
	c.lastOutSeq = in.SequenceNumber
	c.lastInTS = in.Timestamp
	c.lastOutTS = in.Timestamp
	if pic, wide, tl0, ok := readVP8(in.Payload); ok && pic.present {
		c.havePic = true
		c.picWide = wide
		c.lastInPic = pic.id
		c.lastOutPic = pic.id
		if tl0.present {
			c.haveTL0 = true
			c.lastInTL0 = tl0.id
			c.lastOutTL0 = tl0.id
		}
	}
}

func (c *streamContinuity) retarget(layer string, in *rtp.Packet) {
	c.layer = layer
	c.seqShift = (c.lastOutSeq + 1) - in.SequenceNumber
	c.tsShift = (c.lastOutTS + 1) - in.Timestamp
	if pic, _, tl0, ok := readVP8(in.Payload); ok && c.havePic && pic.present {
		c.picShift = (c.lastOutPic + 1) - pic.id
		if c.haveTL0 && tl0.present {
			c.tl0Shift = (c.lastOutTL0 + 1) - tl0.id
		}
	}
}

func (c *streamContinuity) payload(in []byte) (out []byte, pic uint16, tl0 uint8, rewrite bool) {
	if c.picShift == 0 && c.tl0Shift == 0 {
		return nil, 0, 0, false
	}
	desc, wide, tl0Desc, ok := readVP8(in)
	if !ok || !desc.present {
		return nil, 0, 0, false
	}
	mod := uint16(0x7F)
	if wide {
		mod = 0x7FFF
	}
	pic = (desc.id + c.picShift) & mod
	if tl0Desc.present {
		tl0 = tl0Desc.id + c.tl0Shift
	}
	patched := patchVP8(in, pic, tl0, tl0Desc.present)
	return patched, pic, tl0, patched != nil
}

func (c *streamContinuity) trackPicture(in []byte, outPic uint16, outTL0 uint8, rewritten bool) {
	pic, wide, tl0, ok := readVP8(in)
	if !ok || !pic.present {
		return
	}
	c.havePic = true
	c.picWide = wide
	c.lastInPic = pic.id
	if rewritten {
		c.lastOutPic = outPic
	} else {
		mod := uint16(0x7F)
		if wide {
			mod = 0x7FFF
		}
		c.lastOutPic = (pic.id + c.picShift) & mod
	}
	if !tl0.present {
		return
	}
	c.haveTL0 = true
	c.lastInTL0 = tl0.id
	if rewritten {
		c.lastOutTL0 = outTL0
	} else {
		c.lastOutTL0 = tl0.id + c.tl0Shift
	}
}

func seqAhead(next, prev uint16) bool {
	return int16(next-prev) > 0
}

type vp8Field struct {
	present bool
	id      uint16
}

type vp8TL0 struct {
	present bool
	id      uint8
}

// readVP8 reports the picture id width actually on the packet. 15-bit ids
// stay 15-bit; 7-bit ids stay 7-bit. Widening them would change the size of
// a packet that is already routed.
func readVP8(payload []byte) (pic vp8Field, wide bool, tl0 vp8TL0, ok bool) {
	var parsed codecs.VP8Packet
	if _, err := parsed.Unmarshal(payload); err != nil {
		return vp8Field{}, false, vp8TL0{}, false
	}
	if parsed.I == 1 {
		pic = vp8Field{present: true, id: parsed.PictureID}
		wide = len(payload) > 2 && payload[2]&0x80 != 0
	}
	if parsed.L == 1 {
		tl0 = vp8TL0{present: true, id: parsed.TL0PICIDX}
	}
	return pic, wide, tl0, true
}

// layerSwitchAllowed is true when a packet may start a new layer.
// A VP8 packet that carries a picture id (what Chrome sends) may switch
// only on a keyframe, because a delta frame refers to the previous layer.
// A packet with no picture id is the synthetic simulcast probe; it has no
// frame for a decoder to freeze, so the switch is not held back.
func layerSwitchAllowed(payload []byte) bool {
	var parsed codecs.VP8Packet
	if _, err := parsed.Unmarshal(payload); err != nil || parsed.I == 0 {
		return true
	}
	return vp8KeyStart(payload)
}

// vp8KeyStart reports a VP8 keyframe at the first packet of the frame.
// RFC 6386 puts the frame-type bit in the first byte after the descriptor.
func vp8KeyStart(payload []byte) bool {
	var parsed codecs.VP8Packet
	frame, err := parsed.Unmarshal(payload)
	if err != nil || parsed.S == 0 || len(frame) == 0 {
		return false
	}
	return frame[0]&0x01 == 0
}

// patchVP8 rewrites the picture id and TL0PICIDX in place, keeping the
// descriptor's existing width. A copy is returned so other subscribers still
// see the publisher's bytes.
func patchVP8(payload []byte, pic uint16, tl0 uint8, writeTL0 bool) []byte {
	if len(payload) < 2 || payload[0]&0x80 == 0 || payload[1]&0x80 == 0 {
		return nil
	}
	out := append([]byte(nil), payload...)
	idx := 2
	if out[idx]&0x80 != 0 {
		if idx+1 >= len(out) {
			return nil
		}
		out[idx] = 0x80 | byte((pic>>8)&0x7F)
		out[idx+1] = byte(pic)
		idx += 2
	} else {
		out[idx] = byte(pic & 0x7F)
		idx++
	}
	if writeTL0 && payload[1]&0x40 != 0 && idx < len(out) {
		out[idx] = tl0
	}
	return out
}
