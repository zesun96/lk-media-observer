package report

import (
	"strings"
	"testing"

	"lk-media-observer/internal/store"
	"lk-media-observer/internal/telemetry"
)

func TestLatestSelectionPerViewer(t *testing.T) {
	db, err := store.OpenJournal("")
	if err != nil {
		t.Fatal(err)
	}
	var rows []telemetry.Row
	add := func(leg, tag, kind, media, choice string, at int64) {
		join := "md1_" + strings.Repeat(tag, 22) + "_" + leg + "_" + strings.Repeat("a", 32)
		rows = append(rows, telemetry.Row{ID: string(rune('a' + len(rows))), At: at, Room: "RM_" + leg, Peer: "PA_" + leg + tag,
			Name: "lm-p-test", JoinID: join, Origin: "client", Kind: kind, Source: media, Reason: choice})
	}
	// Old A evidence arrives late. The transport carrying the event does
	// not identify what the remote user was actually seeing or hearing.
	add("B", "a", "playbackSelection", "video", "A", 140)
	add("A", "a", "playbackSelection", "video", "B", 120)
	add("A", "a", "playbackSelection", "audio", "B", 110)
	add("B", "a", "playbackSelectionSample", "video", "A", 180)
	add("B", "b", "playbackSelection", "audio", "A", 140)
	add("B", "b", "playbackSelection", "video", "mixed", 142)
	add("B", "c", "playbackSelectionSample", "video", "C", 187)
	add("B", "d", "playbackSelectionSample", "camera", "A", 191)
	if err = db.Insert(t.Context(), rows); err != nil {
		t.Fatal(err)
	}
	res, err := Analyze(t.Context(), db, store.Query{From: 100, To: 200})
	if err != nil || len(res.Meetings) != 1 {
		t.Fatalf("meeting %v %+v", err, res.Meetings)
	}
	stats := res.Meetings[0].Playback
	if stats == nil || stats.Viewers != 2 || stats.VideoSwitches != 0 || stats.AudioSwitches != 0 ||
		stats.VideoPaths == nil || *stats.VideoPaths != (PlaybackPaths{A: 1, Mixed: 1}) ||
		stats.AudioPaths == nil || *stats.AudioPaths != (PlaybackPaths{A: 1, B: 1}) {
		t.Fatalf("playback %+v", stats)
	}
	detail, err := Analyze(t.Context(), db, store.Query{From: 100, To: 200, Room: "RM_B"})
	if err != nil || len(detail.Events) != 3 {
		t.Fatalf("expected three changes and no periodic samples: %+v %v", detail.Events, err)
	}
	single, err := Analyze(t.Context(), db, store.Query{From: 150, To: 200})
	if err != nil || len(single.Meetings) != 1 || single.Meetings[0].Playback == nil ||
		single.Meetings[0].Playback.VideoPaths == nil || single.Meetings[0].Playback.VideoPaths.A != 1 ||
		single.Meetings[0].Playback.AudioPaths != nil {
		t.Fatalf("checkpoint window %+v %v", single.Meetings, err)
	}
	var choice selectedPath
	choice.merge(selectedPath{130, "A"})
	choice.merge(selectedPath{130, "B"})
	if choice.value != "mixed" {
		t.Fatal("time ties must be independent of query order")
	}
}

func TestPlaybackConcealmentUsesSelectedPath(t *testing.T) {
	db, err := store.OpenJournal("")
	if err != nil {
		t.Fatal(err)
	}
	var rows []telemetry.Row
	add := func(leg, user, source, path string, ms int64) {
		rows = append(rows, telemetry.Row{
			ID: string(rune('a' + len(rows))), At: 100 + int64(len(rows)), Origin: "client",
			Name: "lm-p-test", Room: "RM_" + leg, Peer: "PA_" + leg + user,
			Kind: "playbackConcealment", Source: source, Reason: path, Duration: ms,
			JoinID: "md1_" + strings.Repeat(user, 22) + "_" + leg + "_" + strings.Repeat("b", 32),
		})
	}
	// A surviving peer can deliver the final observation from the other path.
	add("A", "a", "audio", "B", 103)
	add("B", "a", "audio", "B", 220)
	add("B", "b", "audio", "A", 100)
	add("A", "a", "video", "A", 850)
	add("B", "c", "audio", "mixed", 450)
	add("A", "d", "audio", "B", 1501)
	add("B", "d", "audio", "B", 99)
	add("A", "e", "audio", "A", 550)
	rows[len(rows)-1].Origin = "sfu"
	add("B", "f", "audio", "B", 450)
	rows[len(rows)-1].JoinID = "ordinary"
	if err := db.Insert(t.Context(), rows); err != nil {
		t.Fatal(err)
	}
	result, err := Analyze(t.Context(), db, store.Query{From: 90, To: 125})
	if err != nil || len(result.Meetings) != 1 || result.Meetings[0].Playback == nil {
		t.Fatalf("missing playback: %v", err)
	}
	got := result.Meetings[0].Playback
	if got.Concealment == nil || *got.Concealment != (PlaybackConcealment{A: 1, B: 2, MaxMs: 220}) ||
		got.Viewers != 2 || got.MaxFrameGapMs != 0 || got.Recovery != nil || got.LongGaps != nil {
		t.Fatalf("incorrect audio totals: %+v", got)
	}
}

func TestPlaybackRecoveryDurationsAcrossLegs(t *testing.T) {
	db, err := store.OpenJournal("")
	if err != nil {
		t.Fatal(err)
	}
	var rows []telemetry.Row
	add := func(leg, tag, kind, source, reason string, ms int64) {
		rows = append(rows, telemetry.Row{ID: string(rune('a' + len(rows))), At: 100 + int64(len(rows)),
			Room: "RM_" + leg, Name: "lm-p-test", Peer: "PA_" + leg + tag, Kind: kind, Source: source,
			Origin: "client", Reason: reason, Duration: ms,
			JoinID: "md1_" + strings.Repeat(tag, 22) + "_" + leg + "_" + strings.Repeat("b", 32)})
	}
	add("A", "a", "playbackState", "video", "restored", 165)
	add("B", "a", "playbackState", "audio", "restored", 0)
	add("A", "a", "playbackRecovery", "", "restored", 15690)
	add("B", "a", "playbackRecovery", "", "restored", 17332)
	add("A", "b", "playbackRecovery", "", "restored", 8899)
	add("A", "c", "playbackRecovery", "video", "restored", 43210)
	add("B", "c", "playbackRecovery", "", "degraded", 43211)
	for _, ms := range []int64{0, -1, 86400001} {
		add("B", "c", "playbackRecovery", "", "restored", ms)
	}
	add("B", "d", "playbackRecovery", "", "restored", 43212)
	rows[len(rows)-1].Origin = "sfu"
	add("A", "e", "playbackRecovery", "", "restored", 43213)
	rows[len(rows)-1].JoinID = "unprotected"
	if err := db.Insert(t.Context(), rows); err != nil {
		t.Fatal(err)
	}
	get := func(until int64) *Playback {
		report, err := Analyze(t.Context(), db, store.Query{From: 90, To: until})
		if err != nil || len(report.Meetings) != 1 || report.Meetings[0].Playback == nil {
			t.Fatalf("expected one meeting: %v %+v", err, report.Meetings)
		}
		return report.Meetings[0].Playback
	}
	old := get(102)
	if old.Recovery != nil || old.Restored != 2 || old.MaxFrameGapMs != 165 {
		t.Fatalf("legacy reports should omit restoration time: %+v", old)
	}
	p := get(125)
	if p.Restored != 2 || p.MaxFrameGapMs != 165 || p.Viewers != 2 || p.VideoViewers != 1 ||
		p.Recovery == nil || *p.Recovery != (PlaybackRecovery{Samples: 3, MaxMs: 17332}) {
		t.Fatalf("unexpected recovery measurements: %+v %+v", p, p.Recovery)
	}
}

func TestLongGapsAcrossLegs(t *testing.T) {
	db, err := store.OpenJournal("")
	if err != nil {
		t.Fatal(err)
	}
	rows := []telemetry.Row{}
	add := func(leg, tag, reason string, duration int64) {
		n := len(rows)
		rows = append(rows, telemetry.Row{
			ID: string(rune('a' + n)), At: 100 + int64(n), Room: "RM_" + leg, Name: "lm-p-test",
			Peer: "PA_" + leg + tag, Origin: "client", Source: "video", Kind: "playbackLongGap",
			JoinID:   "md1_" + strings.Repeat(tag, 22) + "_" + leg + "_" + strings.Repeat("a", 32),
			Duration: duration, Reason: reason,
		})
	}
	add("A", "a", "input-gap", 450)
	add("A", "a", "input-gap", 1020)
	add("B", "a", "late-timer", 671)
	add("B", "b", "background", 750)
	add("A", "b", "output-gap", 845)
	add("B", "c", "unknown", 1000)
	add("B", "c", "background", 449)
	add("B", "c", "background", 86400001)
	add("A", "c", "background", 2000)
	rows[len(rows)-1].Source = "audio"
	add("B", "d", "background", 1600)
	rows[len(rows)-1].Origin = "sfu"
	add("A", "e", "late-timer", 9000)
	rows[len(rows)-1].JoinID = "unprotected"
	if err := db.Insert(t.Context(), rows); err != nil {
		t.Fatal(err)
	}
	report, err := Analyze(t.Context(), db, store.Query{From: 90, To: 120})
	if err != nil || len(report.Meetings) != 1 {
		t.Fatalf("expected one meeting: %v %+v", err, report.Meetings)
	}
	stats := report.Meetings[0].Playback
	if stats == nil || stats.VideoViewers != 2 || stats.Viewers != 2 || stats.MaxFrameGapMs != 1020 || stats.LongGaps == nil ||
		*stats.LongGaps != (PlaybackGaps{Background: 1, LateTimer: 1, InputGap: 2, OutputGap: 1, MaxMs: 1020}) {
		t.Fatalf("playback evidence %+v", stats)
	}
	one, err := Analyze(t.Context(), db, store.Query{From: 102, To: 103})
	if err != nil || len(one.Meetings) != 1 || one.Meetings[0].Playback == nil ||
		one.Meetings[0].Playback.LongGaps == nil || one.Meetings[0].Playback.LongGaps.InputGap != 0 {
		t.Fatalf("window %+v %v", one.Meetings, err)
	}
}
