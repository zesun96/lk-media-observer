package report

import (
	"lk-media-observer/internal/telemetry"
	"testing"
)

func TestDeliverySummary(t *testing.T) {
	row := func(at int64, peer, id, status string) telemetry.Row {
		return telemetry.Row{At: at, Peer: peer, JoinID: id, Kind: "deliveryStatus", Origin: "client", Reason: status}
	}
	events := []telemetry.Row{
		row(30000, "new", "A", "v1/2/5/1/0/2500"),
		row(1000, "old", "A", "v1/9/4/1/2/200"),
		row(2000, "b", "B", "v1/4/2/0/0/5"),
		row(50000, "b", "B", "v1/1/2/0/1/-1"),
		row(50000, "c", "C", "unrecognized"),
	}
	var r Report
	r.correlate(events, "", &group{})
	d := r.Delivery
	if d == nil || d.Joins != 2 || d.Snapshots != 3 || d.Dropped != 7 || d.PeakPending != 9 || d.Failures != 2 || d.OldestMS != 2500 || d.LongestGapMS != 29000 || d.StorageErrors != 1 || len(r.Events) != 0 {
		t.Fatalf("%+v", d)
	}
	r.correlate(events, "old", &group{})
	if r.Delivery.Joins != 1 || r.Delivery.Dropped != 5 {
		t.Fatal(r.Delivery)
	}
	r.correlate(events, "c", &group{})
	if r.Delivery != nil {
		t.Fatal("missing evidence must stay unknown")
	}
}
