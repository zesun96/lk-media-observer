package report

import (
	"context"
	"fmt"
	"testing"

	"lk-media-observer/internal/store"
	"lk-media-observer/internal/telemetry"
)

func TestAttemptReportKeepsRareFailuresAndBoundsEachOutcome(t *testing.T) {
	ctx := context.Background()
	db, err := store.OpenJournal("")
	if err != nil {
		t.Fatal(err)
	}
	var rows []telemetry.Row
	add := func(i int, source, reason string) {
		id := fmt.Sprintf("attempt-%04d", i)
		rows = append(rows, telemetry.Row{
			ID: id + "-try-" + source, JoinID: id, At: int64(1000 + i),
			Origin: "client", Kind: "joinAttempt", Platform: "rn", Version: "2.21.0",
			Source: source, Reason: reason,
		})
	}
	add(0, "failed", "transport")
	add(0, "started", "")
	for i := 1; i <= 75; i++ {
		add(i, "started", "")
		add(i, "connected", "")
	}
	add(76, "started", "")
	add(77, "failed", "timeout")
	if err = db.Insert(ctx, rows); err != nil {
		t.Fatal(err)
	}
	got, err := attemptReport(ctx, db, 1000, 1077)
	if err != nil || got == nil || got.Total != 77 || got.Failed != 1 || got.Connected != 75 ||
		got.Unconfirmed != 1 || len(got.Recent) != 52 || got.Partial {
		t.Fatalf("unexpected counts: %+v, %v", got, err)
	}
	if got.Recent[0].State != "unconfirmed" || got.Recent[1].At != 1075 ||
		got.Recent[50].At != 1026 || got.Recent[51].Reason != "transport" {
		t.Fatal("out-of-order starts or recent successes hid a failure")
	}
}
