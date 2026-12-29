package report

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"lk-media-observer/internal/store"
	"lk-media-observer/internal/telemetry"
)

func TestClockObservationsAreNumericalAndReplayOnly(t *testing.T) {
	now := time.Now()
	base := telemetry.Row{At: now.UnixMilli(), ID: "private-row", Kind: "clockSync", Origin: "client",
		Room: "RM_private", Peer: "PA_secret", JoinID: "private-join", Reason: "-392", Duration: 5}
	for _, alter := range []func(*telemetry.Row){
		func(e *telemetry.Row) { e.Reason = "customer" },
		func(e *telemetry.Row) { e.Duration = 0 },
		func(e *telemetry.Row) { e.Duration = 1001 },
		func(e *telemetry.Row) { e.Reason = "86400001" },
		func(e *telemetry.Row) { e.Origin = "sfu" },
		func(e *telemetry.Row) { e.Bytes = 10 },
		func(e *telemetry.Row) { e.Track = "track" },
	} {
		r := base
		alter(&r)
		if telemetry.Prepare([]telemetry.Row{r}, now) == -1 {
			t.Fatal("invalid measurement passed validation")
		}
	}
	db, _ := store.OpenJournal("")
	ctx := context.Background()
	if telemetry.Prepare([]telemetry.Row{base}, now) != -1 {
		t.Fatal("valid clock rejected")
	}
	if err := db.Insert(ctx, []telemetry.Row{base}); err != nil {
		t.Fatal(err)
	}
	q := store.Query{From: base.At - 1000, To: base.At + 1000, Room: base.Room, Focus: base.Peer}
	room, err := Analyze(ctx, db, q)
	if err != nil || len(room.Events) > 0 || len(room.Rooms) > 0 {
		t.Fatal("unexpected room activity", err)
	}
	q.Replay = true
	capture, err := Replay(ctx, db, q)
	if err != nil || len(capture.Rows) != 1 {
		t.Fatal(capture, err)
	}
	b, _ := json.Marshal(capture.Rows[0])
	if string(b) != `{"at":1000,"kind":"clockSync","origin":"client","detail":{"clockMs":-392,"uncertaintyMs":5}}` {
		t.Fatal(string(b))
	}
}
