package report

import (
	"strings"
	"testing"

	"lk-media-observer/internal/store"
	"lk-media-observer/internal/telemetry"
)

func TestThreePathDirectory(t *testing.T) {
	db, err := store.OpenJournal("")
	if err != nil {
		t.Fatal(err)
	}
	ctx := t.Context()
	var rows []telemetry.Row
	add := func(room, tag, leg, profile, kind, source, reason string, at, duration int64) {
		prefix := "md" + profile + "_" + strings.Repeat(tag, 22) + "_" + leg + "_"
		id := room + tag + kind + source + leg
		rows = append(rows, telemetry.Row{ID: id, Room: room, JoinID: prefix + strings.Repeat("b", 32), Peer: "PA_" + tag, Origin: "client", Kind: kind, Source: source, Reason: reason, At: at, Duration: duration})
	}
	for _, room := range []string{"one", "two", "three", "new-a", "dual", "old", "bad", "lone"} {
		rows = append(rows, telemetry.Row{ID: "sfu" + room, Name: "lm-p-shared", Room: room, Origin: "sfu", Kind: "sample", At: 10, Dir: "down", Bytes: 20})
	}
	add("one", "a", "A", "3", "playbackSelection", "video", "A", 100, 0)
	add("two", "a", "B", "3", "playbackSelection", "audio", "C", 101, 0)
	add("three", "a", "C", "3", "playbackSelection", "video", "C", 103, 0)
	add("three", "a", "C", "3", "playbackConcealment", "audio", "C", 119, 327)
	add("new-a", "a", "A", "3", "playbackRecovery", "", "restored", 120, 14200)
	add("one", "b", "A", "3", "playbackSelection", "video", "B", 105, 0)
	add("three", "b", "C", "3", "playbackSwitch", "video", "C", 107, 0)
	// Same name and session tag, different mode. The legacy records must
	// neither fill the missing path nor take ownership of the new admission.
	add("dual", "b", "B", "1", "playbackSwitch", "audio", "C", 111, 0)
	add("old", "b", "A", "1", "playbackSelection", "audio", "A", 113, 0)
	add("bad", "b", "C", "1", "playbackSelection", "audio", "C", 113, 0)
	add("lone", "d", "C", "3", "playbackSelection", "audio", "C", 100, 0)
	if err := db.Insert(ctx, rows); err != nil {
		t.Fatal(err)
	}
	summary, err := Analyze(ctx, db, store.Query{From: 1, To: 201})
	if err != nil || len(summary.Meetings) != 3 {
		t.Fatalf("%v %+v", err, summary.Meetings)
	}
	for _, m := range summary.Meetings {
		if m.Playback == nil {
			t.Fatalf("missing playback %+v", m)
		}
		p := m.Playback
		switch m.ID {
		case "dual-dual":
			if m.ExpectedPaths != 2 || m.Tripled != 0 || m.Admissions != 1 || m.Paired != 1 || p.AudioSwitches != 0 || m.Down != 40 {
				t.Fatalf("dual %+v", m)
			}
		case "triple-lone":
			if m.ExpectedPaths != 3 || m.Tripled != 0 || m.Admissions != 1 || m.Paired != 0 || m.Legs[0].Path != "C" || p.AudioPaths == nil || p.AudioPaths.C != 1 {
				t.Fatalf("single %+v", m)
			}
		case "triple-new-a":
			if m.ExpectedPaths != 3 || m.Admissions != 2 || m.Paired != 2 || m.Tripled != 1 || len(m.Legs) != 4 || m.Down != 80 {
				t.Fatalf("triple %+v", m)
			}
			if p.Viewers != 2 || p.VideoSwitches != 1 || p.VideoPaths == nil || *p.VideoPaths != (PlaybackPaths{B: 1, C: 1}) || p.AudioPaths == nil || *p.AudioPaths != (PlaybackPaths{C: 1}) ||
				p.Recovery == nil || p.Recovery.MaxMs != 14200 || p.Concealment == nil || p.Concealment.C != 1 || p.Concealment.MaxMs != 327 {
				t.Fatalf("playback %+v", p)
			}
		default:
			t.Fatalf("unexpected linked rooms %+v", m)
		}
	}
}
