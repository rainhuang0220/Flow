package router

import (
	"time"

	"github.com/pion/webrtc/v4"
)

const traceMaxSeconds = 60

// TraceEvent is a track or subscription lifecycle mark. At is unix milliseconds.
type TraceEvent struct {
	At         int64  `json:"at"`
	Kind       string `json:"kind"`
	Track      string `json:"track"`
	Publisher  string `json:"publisher"`
	Subscriber string `json:"subscriber,omitempty"`
	InSSRC     uint32 `json:"inSsrc,omitempty"`
}

// TraceRow is one publisher video layer and one subscriber for one second.
// The counts are deltas for that second, not cumulatives.
type TraceRow struct {
	Track      string `json:"track"`
	Publisher  string `json:"publisher"`
	Subscriber string `json:"subscriber"`
	InSSRC     uint32 `json:"inSsrc"`
	OutSSRC    uint32 `json:"outSsrc"`
	Read       uint64 `json:"read"`
	Handed     uint64 `json:"handed"`
	Wrote      uint64 `json:"wrote"`
	WriteErr   uint64 `json:"writeErr"`
	Skipped    uint64 `json:"skipped"`
	LastInSeq  uint16 `json:"lastInSeq"`
	LastOutSeq uint16 `json:"lastOutSeq"`
}

// TraceTick is one sampler tick. Rows is empty when no video subscription exists yet.
type TraceTick struct {
	At   int64      `json:"at"`
	Rows []TraceRow `json:"rows"`
}

// TraceFail is the first WriteRTP error seen while a trace is running.
type TraceFail struct {
	At         int64  `json:"at,omitempty"`
	Text       string `json:"text,omitempty"`
	State      string `json:"state,omitempty"`
	Track      string `json:"track,omitempty"`
	Subscriber string `json:"subscriber,omitempty"`
}

// TraceView is what the host reads. It contains no media.
type TraceView struct {
	Active   bool         `json:"active"`
	Until    int64        `json:"until"`
	Seconds  []TraceTick  `json:"seconds"`
	Events   []TraceEvent `json:"events"`
	FirstErr TraceFail    `json:"firstErr"`
}

type cumKey struct {
	track, publisher, subscriber string
	inSSRC, outSSRC              uint32
}

type cumVal struct {
	read, handed, wrote, writeErr, skipped uint64
	lastIn, lastOut                        uint16
	fail                                   writeFail
}

// EnableTrace turns video accounting on for this room only, for a short
// window. A later call replaces the previous window and its buckets.
func (r *Router) EnableTrace(seconds int) int64 {
	if seconds < 1 {
		seconds = 1
	}
	if seconds > traceMaxSeconds {
		seconds = traceMaxSeconds
	}
	gen := r.traceGen.Add(1)
	until := time.Now().Add(time.Duration(seconds) * time.Second).UnixMilli()
	r.traceMu.Lock()
	r.buckets = nil
	r.events = nil
	r.firstFail = writeFail{}
	r.failTrack = ""
	r.failSub = ""
	r.traceMu.Unlock()
	r.traceUntil.Store(until)
	go r.traceLoop(gen, until)
	return until
}

// Trace returns the buckets collected so far. Safe to call while the window is open.
func (r *Router) Trace() TraceView {
	until := r.traceUntil.Load()
	r.traceMu.Lock()
	defer r.traceMu.Unlock()
	seconds := append([]TraceTick(nil), r.buckets...)
	events := append([]TraceEvent(nil), r.events...)
	return TraceView{
		Active:  until > time.Now().UnixMilli(),
		Until:   until,
		Seconds: seconds,
		Events:  events,
		FirstErr: TraceFail{
			At: r.firstFail.At, Text: r.firstFail.Text, State: r.firstFail.State,
			Track: r.failTrack, Subscriber: r.failSub,
		},
	}
}

func (r *Router) tracing() bool {
	until := r.traceUntil.Load()
	if until == 0 {
		return false
	}
	return time.Now().UnixMilli() < until
}

func (r *Router) noteEvents(events []TraceEvent) {
	if len(events) == 0 || !r.tracing() {
		return
	}
	r.traceMu.Lock()
	r.events = append(r.events, events...)
	r.traceMu.Unlock()
}

func (r *Router) traceLoop(gen uint64, until int64) {
	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	prev := r.videoCum()
	for time.Now().UnixMilli() < until {
		<-tick.C
		if r.traceGen.Load() != gen {
			return
		}
		cur := r.videoCum()
		rows := diffCum(prev, cur)
		prev = cur
		r.traceMu.Lock()
		if r.traceGen.Load() == gen {
			r.buckets = append(r.buckets, TraceTick{At: time.Now().UnixMilli(), Rows: rows})
			r.keepFirstFail(cur)
		}
		r.traceMu.Unlock()
	}
	if r.traceGen.Load() == gen {
		r.traceUntil.Store(0)
	}
}

func (r *Router) keepFirstFail(cur map[cumKey]cumVal) {
	for key, val := range cur {
		if val.fail.Text == "" {
			continue
		}
		if r.firstFail.Text == "" || (val.fail.At != 0 && (r.firstFail.At == 0 || val.fail.At < r.firstFail.At)) {
			r.firstFail = val.fail
			r.failTrack = key.track
			r.failSub = key.subscriber
		}
	}
}

func (r *Router) videoCum() map[cumKey]cumVal {
	r.mu.RLock()
	tracks := make([]*trackState, 0, len(r.tracks))
	for _, ts := range r.tracks {
		if ts.kind == webrtc.RTPCodecTypeVideo {
			tracks = append(tracks, ts)
		}
	}
	r.mu.RUnlock()

	out := make(map[cumKey]cumVal)
	for _, ts := range tracks {
		ts.mu.RLock()
		type pair struct {
			id  string
			sub *subscription
			ls  *layerState
		}
		pairs := make([]pair, 0, len(ts.subs))
		for id, sub := range ts.subs {
			ls := ts.layers[sub.layer]
			pairs = append(pairs, pair{id: id, sub: sub, ls: ls})
		}
		layers := make([]*layerState, 0, len(ts.layers))
		if len(ts.subs) == 0 {
			for _, ls := range ts.layers {
				layers = append(layers, ls)
			}
		}
		publisher := ts.publisherID
		track := ts.id
		ts.mu.RUnlock()

		for _, item := range pairs {
			key := cumKey{track: track, publisher: publisher, subscriber: item.id}
			val := cumVal{
				handed: item.sub.handed.Load(), skipped: item.sub.skipped.Load(),
				wrote: item.sub.wrote.Load(), writeErr: item.sub.writeErr.Load(),
				lastOut: uint16(item.sub.lastOut.Load()),
			}
			if item.ls != nil {
				key.inSSRC = uint32(item.ls.ssrc)
				val.read = item.ls.readN.Load()
				val.lastIn = uint16(item.ls.lastSeq.Load())
			}
			val.lastOut = uint16(item.sub.lastOut.Load())
			if item.sub.sender != nil {
				params := item.sub.sender.GetParameters()
				if len(params.Encodings) > 0 {
					key.outSSRC = uint32(params.Encodings[0].SSRC)
				}
			}
			if v := item.sub.fail.Load(); v != nil {
				val.fail = v.(writeFail)
			}
			out[key] = val
		}
		for _, ls := range layers {
			key := cumKey{track: track, publisher: publisher, inSSRC: uint32(ls.ssrc)}
			out[key] = cumVal{read: ls.readN.Load(), lastIn: uint16(ls.lastSeq.Load())}
		}
	}
	return out
}

func diffCum(prev, cur map[cumKey]cumVal) []TraceRow {
	rows := make([]TraceRow, 0, len(cur))
	for key, now := range cur {
		was := prev[key]
		rows = append(rows, TraceRow{
			Track: key.track, Publisher: key.publisher, Subscriber: key.subscriber,
			InSSRC: key.inSSRC, OutSSRC: key.outSSRC,
			Read: now.read - was.read, Handed: now.handed - was.handed,
			Wrote: now.wrote - was.wrote, WriteErr: now.writeErr - was.writeErr,
			Skipped:   now.skipped - was.skipped,
			LastInSeq: now.lastIn, LastOutSeq: now.lastOut,
		})
	}
	return rows
}
