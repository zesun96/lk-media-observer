package report

import (
	"strconv"
	"strings"

	"lk-media-observer/internal/telemetry"
)

// Delivery contains observed maxima, not the current state of a disconnected
// device. Counters are cumulative for one join, so summing samples overcounts.
type Delivery struct {
	Joins, Snapshots                                                      int
	PeakPending, Dropped, StorageErrors, Failures, OldestMS, LongestGapMS int64
}

type queueHealth struct {
	Delivery
	last int64
}

func recordHealth(joins map[string]queueHealth, e telemetry.Row) {
	if e.JoinID == "" || len(e.Reason) > 100 {
		return
	}
	fields := strings.Split(e.Reason, "/")
	if len(fields) != 6 || fields[0] != "v1" {
		return
	}
	var data [5]int64
	for i, field := range fields[1:] {
		n, err := strconv.ParseUint(field, 10, 42)
		if err != nil {
			return
		}
		data[i] = int64(n)
	}
	v := joins[e.JoinID]
	v.Snapshots++
	if v.last > 0 {
		v.LongestGapMS = max(v.LongestGapMS, e.At-v.last)
	}
	v.last = e.At
	v.PeakPending = max(v.PeakPending, data[0])
	v.Dropped = max(v.Dropped, data[1])
	v.StorageErrors = max(v.StorageErrors, data[2])
	v.Failures = max(v.Failures, data[3])
	v.OldestMS = max(v.OldestMS, data[4])
	joins[e.JoinID] = v
}

func deliverySummary(joins map[string]queueHealth) *Delivery {
	if len(joins) == 0 {
		return nil
	}
	d := &Delivery{Joins: len(joins)}
	for _, v := range joins {
		d.Snapshots += v.Snapshots
		d.Dropped += v.Dropped
		d.StorageErrors += v.StorageErrors
		d.PeakPending = max(d.PeakPending, v.PeakPending)
		d.Failures = max(d.Failures, v.Failures)
		d.OldestMS = max(d.OldestMS, v.OldestMS)
		d.LongestGapMS = max(d.LongestGapMS, v.LongestGapMS)
	}
	return d
}
