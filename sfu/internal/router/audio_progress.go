package router

import "github.com/pion/webrtc/v4"

// AudioProgress only reports authorized sources to a subscriber. No SSRC,
// addresses or audio samples leave the router.
type AudioProgress struct {
	Peer       string `json:"peer"`
	Track      string `json:"track"`
	Published  uint64 `json:"published"`
	Subscribed bool   `json:"subscribed"`
}

func (r *Router) AudioProgress(subscriber string) []AudioProgress {
	r.mu.RLock()
	list := make([]*trackState, 0, len(r.tracks))
	for _, ts := range r.tracks {
		if ts.kind == webrtc.RTPCodecTypeAudio && ts.publisherID != subscriber && r.allowed(ts, r.current()) {
			list = append(list, ts)
		}
	}
	r.mu.RUnlock()
	rows := make([]AudioProgress, 0, len(list))
	for _, ts := range list {
		ts.mu.RLock()
		row := AudioProgress{Peer: ts.publisherID, Track: ts.id, Subscribed: ts.subs[subscriber] != nil}
		for _, layer := range ts.layers {
			row.Published += layer.readN.Load()
		}
		ts.mu.RUnlock()
		rows = append(rows, row)
	}
	return rows
}
