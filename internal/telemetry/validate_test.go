package telemetry

import (
	"testing"
	"time"
)

func TestPrepare(t *testing.T) {
	now := time.Now()
	row := Row{Room: "RM", Kind: "connected", Origin: "client"}
	batch := []Row{row, row}
	if i := Prepare(batch, now); i != -1 || batch[0].At != now.UnixMilli() || batch[0].ID == "" || batch[0].ID == batch[1].ID {
		t.Fatal(i, batch)
	}
	for _, bad := range []Row{
		batch[0],
		{Room: "RM", Kind: "sample", Origin: "client"},
		{Room: "RM", Kind: "connected", Origin: "client", At: now.Add(-15 * 24 * time.Hour).UnixMilli()},
		{Room: "RM", Kind: "connected", Origin: "client", At: now.Add(6 * time.Minute).UnixMilli()},
	} {
		if i := Prepare([]Row{batch[0], bad}, now); i != 1 {
			t.Errorf("invalid record index = %d, want 1", i)
		}
	}
}
