package router

import (
	"testing"

	"github.com/pion/webrtc/v4"
	"github.com/txhy/sfu/internal/peer"
)

func TestPausedPublisherNeedsFreshIntentForEachKind(t *testing.T) {
	r := NewRouter("room")
	host := &peer.Peer{ID: "a", ParticipantID: 1}
	talker := &peer.Peer{ID: "b", ParticipantID: 2}
	late := &peer.Peer{ID: "c", ParticipantID: 3}
	r.AddPeer(host)
	r.AddPeer(talker)
	check := func(p *peer.Peer, audio, video bool) {
		t.Helper()
		for kind, want := range map[webrtc.RTPCodecType]bool{webrtc.RTPCodecTypeAudio: audio, webrtc.RTPCodecTypeVideo: video} {
			ts := &trackState{publisherID: p.ID, publisherPID: p.ParticipantID, kind: kind}
			if r.allowed(ts, r.current()) != want {
				t.Fatalf("peer %s %v want %v", p.ID, kind, want)
			}
		}
	}
	check(talker, true, true)
	r.SetPolicy(MediaPolicy{HostPID: 1, InteractionPaused: true})
	r.AddPeer(late)
	check(host, true, true)
	r.ResumePublication(talker, webrtc.RTPCodecTypeAudio)
	r.SetPolicy(MediaPolicy{HostPID: 1})
	check(talker, false, false)
	check(late, false, false)
	r.ResumePublication(talker, webrtc.RTPCodecTypeAudio)
	check(talker, true, false)
	check(late, false, false)
	r.ResumePublication(late, webrtc.RTPCodecTypeVideo)
	check(late, false, true)
	r.SetPolicy(MediaPolicy{HostPID: 1, InteractionPaused: true})
	r.SetPolicy(MediaPolicy{HostPID: 1})
	check(talker, false, false)
	r.RemovePeer(talker.ID)
	r.AddPeer(talker)
	check(talker, true, true)
}
