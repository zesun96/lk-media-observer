package report

import (
	"context"
	"sort"

	"lk-media-observer/internal/store"
)

type Attempt struct {
	JoinID, State, Reason, Platform, Version string
	At, Duration                             int64
}

type AttemptReport struct {
	Total, Connected, Failed, Cancelled, Unconfirmed int
	Partial                                          bool
	Recent                                           []Attempt
}

// The scope is one SDK connection attempt, including each separate leg of a
// redundant call. Time selection is by event time. A start without a terminal
// result in the window is not a confirmed failure.
func attemptReport(ctx context.Context, db store.Store, from, to int64) (*AttemptReport, error) {
	byID := map[string]Attempt{}
	partial, err := db.Scan(ctx, store.Query{From: from, To: to, Attempts: true}, func(r store.Record) {
		if !r.ValidAttempt() {
			return
		}
		a, exists := byID[r.JoinID]
		if exists {
			if r.Source == "started" {
				return
			}
			if a.State != "started" && a.State != r.Source {
				a.State = "conflict"
				a.Reason = ""
				a.Duration = 0
				a.At = max(r.At, a.At)
				byID[r.JoinID] = a
				return
			}
			if a.State == r.Source && r.At <= a.At {
				return
			}
		}
		byID[r.JoinID] = Attempt{JoinID: r.JoinID, State: r.Source, At: r.At, Duration: r.Duration, Reason: r.Reason, Platform: r.Platform, Version: r.Version}
	})
	if err != nil || (len(byID) == 0 && !partial) {
		return nil, err
	}
	result := &AttemptReport{Total: len(byID), Partial: partial, Recent: []Attempt{}}
	for _, a := range byID {
		switch a.State {
		case "connected":
			result.Connected++
		case "failed":
			result.Failed++
		case "cancelled":
			result.Cancelled++
		default:
			a.State = "unconfirmed"
			result.Unconfirmed++
		}
		result.Recent = append(result.Recent, a)
	}
	sort.Slice(result.Recent, func(i, j int) bool {
		a, b := result.Recent[i], result.Recent[j]
		if a.At != b.At {
			return a.At > b.At
		}
		return a.JoinID < b.JoinID
	})
	// A burst of successful joins must not hide the last failed attempt.
	selected := make([]Attempt, 0, min(200, len(result.Recent)))
	seen := map[string]int{}
	for _, a := range result.Recent {
		if seen[a.State] < 50 {
			selected = append(selected, a)
			seen[a.State]++
		}
	}
	result.Recent = selected
	return result, nil
}
