package report

import (
	"context"
	"strings"
	"testing"

	"lk-media-observer/internal/store"
	"lk-media-observer/internal/telemetry"
)

func TestDualDirectory(t *testing.T) {
	ctx := context.Background()
	db, err := store.OpenJournal("")
	if err != nil {
		t.Fatal(err)
	}
	var rows []telemetry.Row
	add := func(room, peer, path, token, name string) {
		join := "md1_" + strings.Repeat(token, 22) + "_" + path + "_" + strings.Repeat("a", 32)
		rows = append(rows, telemetry.Row{ID: room + peer, At: 100, Room: room, Peer: peer, Track: "T", Origin: "client", JoinID: join, Kind: "sample", Dir: "down", Bytes: 300},
			telemetry.Row{ID: "s" + room + peer, At: 105, Room: room, Peer: peer, Name: name, Track: "T", Origin: "sfu", Kind: "sample", Dir: "down", Bytes: 110})
	}
	add("R1", "X", "A", "a", "lm-p-main")
	add("R2", "Y", "B", "a", "lm-p-main")
	add("R2", "Z", "B", "a", "lm-p-main")
	add("R2", "W", "B", "b", "lm-p-main")
	add("R3", "U", "A", "c", "lm-p-main")
	add("R4", "V", "B", "c", "lm-p-next")
	add("R5", "P", "B", "d", "lm-p-main")
	add("R6", "Q", "B", "d", "lm-p-main")
	add("R7", "R", "A", "e", "lm-m-standard")
	add("R8", "S", "B", "e", "lm-m-standard")
	if err := db.Insert(ctx, rows); err != nil {
		t.Fatal(err)
	}
	q := store.Query{From: 1, To: 201}
	r, err := Analyze(ctx, db, q)
	if err != nil || len(r.Meetings) != 1 || len(r.Rooms) != 8 {
		t.Fatalf("%+v %v", r.Meetings, err)
	}
	m := r.Meetings[0]
	if m.Playback != nil {
		t.Fatal("old recordings have no playback evidence")
	}
	if len(m.Legs) != 2 || m.Legs[0].Path != "A" || m.Legs[1].Room != "R2" || m.Admissions != 2 || m.Paired != 1 || m.Down != 440 {
		t.Fatalf("%+v", m)
	}
	q.Room = "R2"
	r, err = Analyze(ctx, db, q)
	if err != nil || len(r.Meetings) != 0 || r.Rooms[0].Down != 330 {
		t.Fatalf("%v %+v", err, r)
	}
}

func TestPlaybackAcrossLegsAndReplacementRoom(t *testing.T) {
	db, err := store.OpenJournal("")
	if err != nil {
		t.Fatal(err)
	}
	ctx := t.Context()
	var rows []telemetry.Row
	add := func(room, leg, tag, kind, source, reason string, gap int64) {
		join := "md1_" + strings.Repeat(tag, 22) + "_" + leg + "_" + strings.Repeat("f", 32)
		id := string(rune('a' + len(rows)))
		rows = append(rows, telemetry.Row{ID: id, At: 110 + int64(len(rows)), Room: room, Peer: "PA_" + id,
			Name: "lm-p-r", JoinID: join, Origin: "client", Kind: kind, Source: source, Reason: reason, Duration: gap})
	}
	add("RM_a", "A", "a", "playbackState", "video", "protected", 65)
	add("RM_b", "B", "a", "playbackState", "video", "degraded", 96)
	add("RM_b", "B", "a", "playbackSwitch", "video", "B", 0)
	add("RM_b", "B", "a", "playbackSwitch", "audio", "B", 0)
	add("RM_a2", "A", "a", "playbackState", "video", "restored", 91)
	add("RM_b", "B", "b", "playbackState", "audio", "ended", 0)
	add("RM_b", "B", "b", "playbackState", "audio", "unprotected", 0)
	add("RM_b", "B", "c", "playbackState", "invalid", "restored", 800)
	add("RM_b", "B", "c", "playbackSwitch", "audio", "unknown", 0)
	if err = db.Insert(ctx, rows); err != nil {
		t.Fatal(err)
	}
	r, err := Analyze(ctx, db, store.Query{From: 1, To: 200})
	if err != nil || len(r.Meetings) != 1 {
		t.Fatalf("no logical meeting: %v", err)
	}
	p := r.Meetings[0].Playback
	want := Playback{Viewers: 2, VideoViewers: 1, Degraded: 1, Restored: 1, AudioSwitches: 1, VideoSwitches: 1, MaxFrameGapMs: 96}
	want.StartedSingle = 1
	if p == nil || *p != want {
		t.Fatalf("playback: got %+v want %+v", p, want)
	}
}

func TestPlaybackOnOneLegDoesNotInferPairing(t *testing.T) {
	db, err := store.OpenJournal("")
	if err != nil {
		t.Fatal(err)
	}
	ctx := t.Context()
	var rows []telemetry.Row
	for _, tag := range []string{"a", "b"} {
		join := "md1_" + strings.Repeat(tag, 22) + "_B_" + strings.Repeat("1", 32)
		rows = append(rows, telemetry.Row{ID: tag, At: 120, Name: "lm-p-demo", Room: "RM_" + tag, Peer: "PA_" + tag, Origin: "client", JoinID: join, Kind: "playbackState", Source: "video", Reason: "checkpoint", Duration: 73})
	}
	if err = db.Insert(ctx, rows); err != nil {
		t.Fatal(err)
	}
	report, err := Analyze(ctx, db, store.Query{From: 100, To: 190})
	if err != nil || len(report.Meetings) != 2 {
		t.Fatalf("single sites: %+v %v", report.Meetings, err)
	}
	for _, m := range report.Meetings {
		if m.Paired != 0 || m.Admissions != 1 || len(m.Legs) != 1 || m.Legs[0].Path != "B" || m.Playback == nil || *m.Playback != (Playback{Viewers: 1, VideoViewers: 1, MaxFrameGapMs: 73}) {
			t.Fatalf("unexpected meeting %+v", m)
		}
	}
	detail, err := Analyze(ctx, db, store.Query{From: 100, To: 190, Room: "RM_a"})
	if err != nil || len(detail.Events) != 0 {
		t.Fatalf("periodic checkpoint in timeline: %+v %v", detail.Events, err)
	}
}
