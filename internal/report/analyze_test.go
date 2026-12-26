package report

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"lk-media-observer/internal/demo"
	"lk-media-observer/internal/store"
	"lk-media-observer/internal/telemetry"
)

func TestJournalAndAnalytics(t *testing.T) {
	file := filepath.Join(t.TempDir(), "events.jsonl")
	db, err := store.OpenJournal(file)
	if err != nil {
		t.Fatal(err)
	}
	rows := []telemetry.Row{
		{ID: "u", Peer: "owner", Publisher: "owner", Dir: "up", Bytes: 20},
		{ID: "d1", Peer: "x", Dir: "down", Bytes: 12, Padding: 2, RTX: 1, RTT: 446},
		{ID: "d2", Peer: "y", Dir: "down", Bytes: 16, Layers: `{"1":16}`},
		{ID: "c", Peer: "x", Dir: "down", Bytes: 11, Origin: "client"},
		{ID: "a", Peer: "x", Kind: "signalReconnecting", Origin: "client", JoinID: "j", Reason: "attempt-1"},
		{ID: "b", Peer: "x", Kind: "reconnecting", Origin: "client", JoinID: "j", Reason: "attempt-1"},
		{ID: "r", Peer: "z", Kind: "reconnected", Origin: "client", JoinID: "j", Duration: 1250},
	}
	for i := range rows {
		e := &rows[i]
		e.Room = "RM"
		e.Track = "TR"
		e.At = int64(2000 + i)
		if e.Kind == "" {
			e.Kind = "sample"
		}
		if e.Origin == "" {
			e.Origin = "sfu"
		}
	}
	for range 2 {
		if err := db.Insert(context.Background(), rows); err != nil {
			t.Fatal(err)
		}
	}
	db, err = store.OpenJournal(file)
	if err != nil {
		t.Fatal(err)
	}
	q := store.Query{From: 1, To: 4000, Room: "RM"}
	q.Focus = "x"
	data, err := Analyze(context.Background(), db, q)
	if err != nil {
		t.Fatal(err)
	}
	g := data.Rooms[0]
	if g.Down != 31 || g.Up != 20 || g.Samples != 3 || g.Reconnects != 1 || g.Clients != 2 || g.ClientJoins != 1 || g.Sessions != 3 || g.Peers != 4 || g.RTT != 446 || len(data.Events) != 3 || len(data.Edges) != 1 || data.Edges[0].Publisher != "owner" || data.Points[0].Down != 15 {
		t.Fatalf("%+v %+v", g, data)
	}
	q.Origin = "client"
	q.Focus = ""
	data, _ = Analyze(context.Background(), db, q)
	if data.Rooms[0].Down != 11 || data.Rooms[0].Origin != "client" {
		t.Fatal(data)
	}
}

func TestThreeHundred(t *testing.T) {
	db := demo.New()
	r, err := Analyze(context.Background(), db, store.Query{From: 1, To: time.Now().UnixMilli() + 1, Room: "RM_DEMO1"})
	if err != nil || r.Rooms[0].Peers != 300 || r.Rooms[0].Samples != 37080 || len(r.Edges) != 309 {
		t.Fatal(err, r.Rooms)
	}
}

func TestDetectorEvidence(t *testing.T) {
	db, _ := store.OpenJournal("")
	events := []telemetry.Row{
		{ID: "a", Room: "RM", Peer: "PA", Origin: "client", Kind: "observertcIssue", Reason: "ice-connection-failed", At: 1000},
		{ID: "b", Room: "RM", Peer: "PA", Origin: "client", Kind: "observertcResolved", Reason: "ice-connection-failed", At: 2300, Duration: 1300},
		{ID: "c", Room: "RM", Peer: "PA", Origin: "client", Kind: "observertcScore", Reason: "4.2", At: 2400},
	}
	if err := db.Insert(context.Background(), events); err != nil {
		t.Fatal(err)
	}
	r, err := Analyze(context.Background(), db, store.Query{From: 1, To: 5000, Room: "RM", Focus: "PA"})
	if err != nil || len(r.Events) != 3 || len(r.Alerts) != 1 || r.Alerts[0].Level != "high" || r.Rooms[0].Samples != 0 || r.Rooms[0].Reconnects != 0 {
		t.Fatal(r, err)
	}
}

func TestTraceReplay(t *testing.T) {
	db, _ := store.OpenJournal("")
	rows := []telemetry.Row{
		{ID: "j-003", At: 10, Room: "RM", Peer: "PA", JoinID: "j", Kind: "rtcstats.createOfferOnFailure", Source: "PC_1", Origin: "client"},
		{ID: "j-002", At: 10, Room: "RM", Peer: "PA", JoinID: "j", Kind: "rtcstats.createOffer", Source: "PC_1", Origin: "client"},
		{ID: "j-004", At: 11, Room: "RM", Peer: "PB", JoinID: "j", Kind: "sample", Origin: "client", Dir: "down", Track: "TR", Bytes: 900},
		{ID: "j-005", At: 12, Room: "RM", Peer: "PB", JoinID: "j", Kind: "ice", Origin: "client"},
	}
	for i := 0; i < 2; i++ {
		if err := db.Insert(context.Background(), rows); err != nil {
			t.Fatal(err)
		}
	}
	r, err := Analyze(context.Background(), db, store.Query{From: 1, To: 100, Room: "RM", Focus: "PB"})
	if err != nil || len(r.Alerts) != 1 || len(r.Events) != 3 || r.Events[0].ID != "j-002" || r.Rooms[0].Down != 900 || r.Rooms[0].Reconnects != 0 {
		t.Fatal(r, err)
	}
}
