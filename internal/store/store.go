package store

import (
	"context"

	"lk-media-observer/internal/telemetry"
)

// Query selects a half-open time range in Unix milliseconds.
// Focus only narrows the per-peer detail, leaving the room totals intact.
type Query struct {
	From, To            int64
	Room, Focus, Origin string
	Step                int64
	Replay              bool
}

// Record separates storage-side aggregates from the ingestion wire format.
// A raw row has no aggregate metadata.
type Record struct {
	telemetry.Row
	FirstAt, Observations int64
	Bucket                bool
	// ContextOnly carries known room membership and track ownership from
	// before the selected interval. It must not contribute to any totals.
	ContextOnly bool
}

// Store persists observations and reports whether a scan was truncated.
type Store interface {
	Insert(context.Context, []telemetry.Row) error
	Scan(context.Context, Query, func(Record)) (partial bool, err error)
}
