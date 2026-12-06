package router

import (
	"testing"

	"github.com/pion/webrtc/v4"
)

func TestOpenPolicyForwardsEveryone(t *testing.T) {
	var open MediaPolicy
	if !open.Allows(webrtc.RTPCodecTypeAudio, 0) || !open.Allows(webrtc.RTPCodecTypeVideo, 4) {
		t.Fatal("open policy dropped a publisher")
	}
}

func TestHostedPolicyAllowsOneAudioAndOneVideo(t *testing.T) {
	hosted := MediaPolicy{Hosted: true, AudioPID: 7, ScreenPID: 9, Set: true}
	if !hosted.Allows(webrtc.RTPCodecTypeAudio, 7) {
		t.Fatal("floor holder was dropped")
	}
	if hosted.Allows(webrtc.RTPCodecTypeAudio, 9) || hosted.Allows(webrtc.RTPCodecTypeAudio, 0) {
		t.Fatal("someone other than the floor holder was forwarded")
	}
	if !hosted.Allows(webrtc.RTPCodecTypeVideo, 9) {
		t.Fatal("screen holder was dropped")
	}
	if hosted.Allows(webrtc.RTPCodecTypeVideo, 7) {
		t.Fatal("the floor holder was treated as the screen holder")
	}
	nobody := MediaPolicy{Hosted: true, Set: true}
	if nobody.Allows(webrtc.RTPCodecTypeAudio, 7) || nobody.Allows(webrtc.RTPCodecTypeVideo, 9) {
		t.Fatal("an empty hosted room forwarded media")
	}
}

func TestAcceptRejectsAStaleSnapshot(t *testing.T) {
	first, stale, changed := Accept(MediaPolicy{}, MediaPolicy{Hosted: true, AudioPID: 7, AudioGen: 1})
	if stale || !changed || first.AudioPID != 7 || !first.Set {
		t.Fatalf("first = %+v stale=%v changed=%v", first, stale, changed)
	}
	same, stale, changed := Accept(first, MediaPolicy{Hosted: true, AudioPID: 7, AudioGen: 1})
	if stale || changed || same.AudioPID != 7 {
		t.Fatalf("repeat = %+v stale=%v changed=%v", same, stale, changed)
	}
	next, stale, changed := Accept(first, MediaPolicy{Hosted: true, AudioPID: 8, AudioGen: 2})
	if stale || !changed || next.AudioPID != 8 {
		t.Fatalf("transfer = %+v stale=%v changed=%v", next, stale, changed)
	}
	back, stale, changed := Accept(next, MediaPolicy{Hosted: true, AudioPID: 7, AudioGen: 1})
	if !stale || changed || back.AudioPID != 8 {
		t.Fatalf("stale transfer = %+v stale=%v changed=%v", back, stale, changed)
	}
	withScreen, stale, changed := Accept(next, MediaPolicy{Hosted: true, AudioPID: 8, AudioGen: 2, ScreenPID: 4, ScreenGen: 2})
	if stale || !changed || withScreen.ScreenPID != 4 {
		t.Fatalf("screen grant = %+v stale=%v changed=%v", withScreen, stale, changed)
	}
	torn, stale, changed := Accept(withScreen, MediaPolicy{Hosted: true, AudioPID: 8, AudioGen: 3, ScreenGen: 1})
	if !stale || changed || torn.ScreenGen != 2 {
		t.Fatalf("torn snapshot = %+v stale=%v changed=%v", torn, stale, changed)
	}
	lie, stale, changed := Accept(next, MediaPolicy{Hosted: true, AudioPID: 1, AudioGen: 2})
	if !stale || changed || lie.AudioPID != 8 {
		t.Fatalf("same generation different holder = %+v stale=%v changed=%v", lie, stale, changed)
	}
}
