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
