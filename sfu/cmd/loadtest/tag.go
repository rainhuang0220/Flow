package main

import (
	"bytes"
	"encoding/binary"
)

// The load test sends synthetic silence, so the payload carries no media the
// measurement depends on. Every packet is stamped with a tag that names the
// publisher and the packet's position in that publisher's stream:
//
//	offset  0..3   magic "FLTM"
//	offset  4..7   publisher client index (uint32, big endian)
//	offset  8..15  packet index since the publisher started (uint64, big endian)
//
// The 16-bit RTP sequence number cannot identify a packet on its own once a
// measurement runs past 65536 packets. The tag can: the SFU forwards RTP
// payloads untouched, and the receiver checks the tag against the sequence
// number and against the publisher's own counter before trusting it.
const tagLen = 16

var tagMagic = [4]byte{'F', 'L', 'T', 'M'}

// encodeTag stamps the measurement tag into the head of payload.
func encodeTag(payload []byte, pubIdx uint32, ext uint64) {
	copy(payload[0:4], tagMagic[:])
	binary.BigEndian.PutUint32(payload[4:8], pubIdx)
	binary.BigEndian.PutUint64(payload[8:16], ext)
}

// decodeTag reads the measurement tag back. ok is false when the payload is
// too short or was not produced by this tool.
func decodeTag(payload []byte) (pubIdx uint32, ext uint64, ok bool) {
	if len(payload) < tagLen {
		return 0, 0, false
	}
	if !bytes.Equal(payload[0:4], tagMagic[:]) {
		return 0, 0, false
	}
	return binary.BigEndian.Uint32(payload[4:8]), binary.BigEndian.Uint64(payload[8:16]), true
}
