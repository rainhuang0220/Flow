package router

import "github.com/pion/webrtc/v4"

// MediaPolicy is the control plane's publish grant for one room.
// Hosted false is the meeting that already exists: every publisher is forwarded.
// Hosted true forwards at most one audio participant and one video participant.
// A zero participant id means nobody holds that grant.
type MediaPolicy struct {
	HostPID           int64
	InteractionPaused bool
	Hosted            bool
	AudioPID          int64
	AudioGen          int64
	ScreenPID         int64
	ScreenGen         int64
	// Set is true once a control-plane snapshot has been applied.
	// The zero policy is not set, and it means open.
	Set bool
}

// Allows reports whether a packet of this kind from this participant may be
// written to subscribers. Open meetings allow everyone. Hosted meetings allow
// only the current holder, and an unknown kind is dropped.
func (p MediaPolicy) Allows(kind webrtc.RTPCodecType, participantID int64) bool {
	if p.InteractionPaused && (p.HostPID <= 0 || participantID != p.HostPID) {
		return false
	}
	if !p.Hosted {
		return true
	}
	switch kind {
	case webrtc.RTPCodecTypeAudio:
		return p.AudioPID != 0 && participantID == p.AudioPID
	case webrtc.RTPCodecTypeVideo:
		return p.ScreenPID != 0 && participantID == p.ScreenPID
	default:
		return false
	}
}

// Accept decides whether next may replace prev.
// The booleans are stale and changed.
// A snapshot is stale when either generation went backwards, or the generations
// are unchanged but the holders are not. Equal snapshots are not a change.
// Applying next only after the previous holder's subscriptions are gone is the
// caller's job: this function does not forward media.
func Accept(prev, next MediaPolicy) (MediaPolicy, bool, bool) {
	if prev.Set {
		if next.AudioGen < prev.AudioGen || next.ScreenGen < prev.ScreenGen {
			return prev, true, false
		}
		if next.AudioGen == prev.AudioGen && next.ScreenGen == prev.ScreenGen {
			same := next.HostPID == prev.HostPID && next.InteractionPaused == prev.InteractionPaused && next.Hosted == prev.Hosted && next.AudioPID == prev.AudioPID && next.ScreenPID == prev.ScreenPID
			if same {
				return prev, false, false
			}
			return prev, true, false
		}
	}
	next.Set = true
	return next, false, true
}
