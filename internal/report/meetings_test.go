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
	if len(m.Legs) != 2 || m.Legs[0].Path != "A" || m.Legs[1].Room != "R2" || m.Admissions != 2 || m.Paired != 1 || m.Down != 440 {
		t.Fatalf("%+v", m)
	}
	q.Room = "R2"
	r, err = Analyze(ctx, db, q)
	if err != nil || len(r.Meetings) != 0 || r.Rooms[0].Down != 330 {
		t.Fatalf("%v %+v", err, r)
	}
}
