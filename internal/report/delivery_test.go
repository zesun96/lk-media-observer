package report

import (
	"context"
	"testing"

	"lk-media-observer/internal/store"
	"lk-media-observer/internal/telemetry"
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

type rollupData struct {
	store.Store
	records []store.Record
}

func (data rollupData) Scan(_ context.Context, _ store.Query, emit func(store.Record)) (bool, error) {
	for _, r := range data.records {
		emit(r)
	}
	return false, nil
}

func TestDeliveryRollupDoesNotConsumeEventCapacity(t *testing.T) {
	data := rollupData{}
	for _, pair := range [][2]string{{"old", "a"}, {"new", "a"}, {"someone", "b"}} {
		data.records = append(data.records, store.Record{
			Row:      telemetry.Row{Room: "R", Peer: pair[0], JoinID: pair[1], Kind: "deliveryStatus", Origin: "client", At: 9000},
			Delivery: &store.Delivery{Snapshots: 144000, Dropped: 2, PeakPending: 10, LongestGapMS: 4000},
		})
	}
	data.records = append(data.records, store.Record{Row: telemetry.Row{At: 6000, Room: "R", Kind: "reconnecting", Origin: "client", Peer: "third", JoinID: "a", ID: "evt"}})
	for focus, want := range map[string]int{"": 2, "old": 1, "new": 1, "third": 1, "someone": 1, "absent": 0} {
		r, err := Analyze(t.Context(), data, store.Query{Room: "R", Focus: focus, From: 1, To: 10000})
		if err != nil || r.Partial || len(r.Rooms) != 1 || r.Rooms[0].ClientJoins != 2 || r.Rooms[0].Peers != 4 || r.Rooms[0].Reconnects != 1 {
			t.Fatal(focus, err, r)
		}
		if want == 0 {
			if r.Delivery != nil {
				t.Fatal(focus, r.Delivery)
			}
		} else if r.Delivery == nil || r.Delivery.Joins != want || r.Delivery.Dropped != int64(2*want) || r.Delivery.Snapshots != 144000*want {
			t.Fatal(focus, r.Delivery)
		}
		if present := focus != "absent" && focus != "someone"; present != (len(r.Events) == 1 && r.Events[0].ID == "evt") {
			t.Fatal(focus, r.Events)
		}
	}
}
