package router

import (
	"testing"
	"time"
)

func TestTraceWindowReplacesThePreviousOne(t *testing.T) {
	r := NewRouter("room")
	r.EnableTrace(30)
	r.noteEvents([]TraceEvent{{At: 1, Kind: "track-added", Track: "t", Publisher: "p", InSSRC: 7}})
	if got := r.Trace(); len(got.Events) != 1 || !got.Active {
		t.Fatalf("trace = %+v", got)
	}
	r.EnableTrace(30)
	if got := r.Trace(); len(got.Events) != 0 || !got.Active {
		t.Fatalf("new window = %+v", got)
	}
	time.Sleep(20 * time.Millisecond)
	if !r.tracing() {
		t.Fatal("trace window closed immediately")
	}
}

func TestDiffCumIsPerSecond(t *testing.T) {
	key := cumKey{track: "t", publisher: "p", subscriber: "s", inSSRC: 1, outSSRC: 2}
	prev := map[cumKey]cumVal{key: {read: 10, handed: 10, wrote: 9, writeErr: 1}}
	cur := map[cumKey]cumVal{key: {read: 25, handed: 20, wrote: 19, writeErr: 1, lastIn: 40, lastOut: 40}}
	rows := diffCum(prev, cur)
	if len(rows) != 1 {
		t.Fatalf("rows = %+v", rows)
	}
	got := rows[0]
	if got.Read != 15 || got.Handed != 10 || got.Wrote != 10 || got.WriteErr != 0 || got.LastInSeq != 40 {
		t.Fatalf("delta = %+v", got)
	}
}

func TestNoteEventsIgnoredWhileIdle(t *testing.T) {
	r := NewRouter("room")
	r.noteEvents([]TraceEvent{{At: 1, Kind: "sub-removed"}})
	if got := r.Trace(); len(got.Events) != 0 {
		t.Fatalf("idle trace stored events: %+v", got.Events)
	}
}
