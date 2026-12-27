package report

import (
	"context"
	"testing"

	"lk-media-observer/internal/store"
	"lk-media-observer/internal/telemetry"
)

func TestRoomDirectory(t *testing.T) {
	ctx := context.Background()
	db, err := store.OpenJournal("")
	if err != nil {
		t.Fatal(err)
	}
	// Exercise storage order independently of event timestamps. The publication
	// is outside the selected interval and its publisher is inactive in it.
	rows := []telemetry.Row{
		{ID: "1", Room: "R", At: 180, Origin: "sfu", Kind: "participant_active", Peer: "P", PeerName: "Visible"},
		{ID: "2", Room: "R", At: 100, Origin: "sfu", Kind: "participant_joined", Peer: "P", PeerName: "Earlier"},
		{ID: "3", Room: "R", At: 150, Origin: "sfu", Kind: "track_published", Peer: "P", Track: "T"},
		{ID: "4", Room: "R", At: 151, Origin: "sfu", Kind: "sample", Peer: "P", Track: "T", Dir: "up", Bytes: 250},
		{ID: "5", Room: "R", At: 152, Origin: "sfu", Kind: "participant_joined", Peer: "Q", PeerName: "Visible"},
		{ID: "6", Room: "R", At: 160, Origin: "sfu", Kind: "participant_joined", Peer: "gone", PeerName: "Hidden"},
		{ID: "7", Room: "R", At: 320, Origin: "sfu", Kind: "sample", Peer: "Q", Dir: "down", Track: "T", Bytes: 125},
		{ID: "8", Room: "R", At: 315, Origin: "client", Kind: "connected", Peer: "Q", PeerName: "Self-reported"},
		{ID: "9", Room: "R", At: 321, Origin: "client", Kind: "sample", Peer: "Q", Dir: "down", Track: "T", Publisher: "wrong", Bytes: 90},
		{ID: "10", Room: "R", At: 390, Origin: "sfu", Kind: "participant_joined", Peer: "P", PeerName: "After"},
		{ID: "11", Room: "Other", At: 189, Origin: "sfu", Kind: "track_published", Peer: "Z", PeerName: "Other", Track: "T"},
		{ID: "12", Room: "Other", At: 191, Origin: "sfu", Kind: "participant_active", Peer: "P", PeerName: "Another room"},
	}
	if err = db.Insert(ctx, rows); err != nil {
		t.Fatal(err)
	}
	for _, origin := range []string{"", "sfu", "client"} {
		d, err := Analyze(ctx, db, store.Query{Room: "R", From: 300, To: 370, Origin: origin, Focus: "Q"})
		if err != nil {
			t.Fatal(err)
		}
		if len(d.Rooms) != 1 || d.Rooms[0].First != 315 || d.Rooms[0].Last != 321 || d.Rooms[0].Peers != 1 || d.Rooms[0].Up != 0 || d.Rooms[0].Samples != 1 || len(d.Points) != 1 || d.Points[0].Up != 0 {
			t.Fatalf("context leaked into totals: %+v", d)
		}
		if len(d.Edges) != 1 || d.Edges[0].Publisher != "P" || len(d.PeerNames) != 2 || d.PeerNames["P"] != "Visible" || d.PeerNames["Q"] != "Visible" {
			t.Fatalf("missing publisher or incorrect name: %+v", d)
		}
		if len(d.Events) != 1 || d.Events[0].PeerName != "" {
			t.Fatalf("unexpected event data: %+v", d.Events)
		}
	}
	list, err := Analyze(ctx, db, store.Query{From: 1, To: 400})
	if err != nil || len(list.PeerNames) != 0 {
		t.Fatal(err, list.PeerNames)
	}
	empty, err := Analyze(ctx, db, store.Query{Room: "R", From: 450, To: 550})
	if err != nil || len(empty.Rooms) != 0 || len(empty.PeerNames) != 0 {
		t.Fatal(err, empty)
	}
}

func TestPublisherEvidenceAndUnnamedArchives(t *testing.T) {
	ctx := context.Background()
	db, _ := store.OpenJournal("")
	rows := []telemetry.Row{
		{Peer: "x", Track: "T", Dir: "down"},
		{Peer: "y", Track: "T", Dir: "up"},
		{Peer: "x", Track: "T2", Dir: "down", Publisher: "z"},
		{Peer: "x", Track: "T3", Dir: "down"},
		{Peer: "archive-A", Track: "aggregate-A-up", Dir: "up", Platform: "mesh-lab-import", Source: "audio+video"},
		{Peer: "archive-B", Track: "aggregate-B-down", Dir: "down", Platform: "mesh-lab-import", Source: "audio+video"},
		{Peer: "x", Track: "SGPA_X", Dir: "up", Source: "signal", Publisher: "x"},
	}
	for i := range rows {
		e := &rows[i]
		e.ID = telemetry.NewID()
		e.At = 10
		e.Room = "R"
		e.Origin = "client"
		e.Kind = "sample"
		e.Bytes = 1
	}
	if err := db.Insert(ctx, rows); err != nil {
		t.Fatal(err)
	}
	d, err := Analyze(ctx, db, store.Query{Room: "R", From: 5, To: 15})
	if err != nil || len(d.Edges) != len(rows) || len(d.PeerNames) != 0 {
		t.Fatal(err, d)
	}
	for _, e := range d.Edges {
		want := map[string]string{"T": "y", "T2": "z"}[e.Track]
		if e.Publisher != want {
			t.Errorf("%s publisher = %q, want %q", e.Track, e.Publisher, want)
		}
	}
}
