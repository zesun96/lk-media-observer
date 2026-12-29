package report

import (
	"context"
	"encoding/json"
	"errors"
	"sort"

	"lk-media-observer/internal/store"
)

// Trace carries relative times and allowlisted values only. Never embed a raw
// telemetry.Row here: it may contain identities, arbitrary reasons or node names.
type Trace struct {
	Format   string       `json:"format"`
	Duration int64        `json:"durationMs"`
	Partial  bool         `json:"partial"`
	Rows     []TracePoint `json:"rows"`
}

type TracePoint struct {
	At       int64   `json:"at"`
	Kind     string  `json:"kind"`
	Origin   string  `json:"origin"`
	Dir      string  `json:"dir,omitempty"`
	Reason   string  `json:"reason,omitempty"`
	Duration int64   `json:"duration,omitempty"`
	Bytes    int64   `json:"bytes,omitempty"`
	Packets  int64   `json:"packets,omitempty"`
	Lost     int64   `json:"lost,omitempty"`
	Nacks    int64   `json:"nacks,omitempty"`
	PLI      int64   `json:"pli,omitempty"`
	RTX      int64   `json:"rtx,omitempty"`
	RTT      float64 `json:"rtt,omitempty"`
	Jitter   float64 `json:"jitter,omitempty"`
	Detail   *Detail `json:"detail,omitempty"`
}

type Detail struct {
	Available   float64 `json:"availableKbps,omitempty"`
	Target      float64 `json:"targetKbps,omitempty"`
	Buffer      float64 `json:"bufferMs,omitempty"`
	Freeze      float64 `json:"freezeMs,omitempty"`
	Concealed   int64   `json:"concealed,omitempty"`
	Decoded     int64   `json:"decoded,omitempty"`
	Clock       int64   `json:"clockMs,omitempty"`
	Uncertainty int64   `json:"uncertaintyMs,omitempty"`
}

func Replay(ctx context.Context, db store.Store, q store.Query) (Trace, error) {
	return replay(ctx, db, q, nil)
}

type TraceGroup struct {
	Format   string  `json:"format"`
	Duration int64   `json:"durationMs"`
	Traces   []Trace `json:"traces"`
}

var ErrSameJoin = errors.New("select distinct admissions")
var ErrLongTrace = errors.New("reduce the time window")
var ErrEmptyTrace = errors.New("missing observations")

// ReplayGroup keeps one shared origin for elapsed times. Never export the SID
// or join ID used for alias checks, even as a label in the returned bundle.
func ReplayGroup(ctx context.Context, db store.Store, q store.Query, peers []string) (TraceGroup, error) {
	var empty TraceGroup
	if q.Room == "" || len(peers) < 2 || len(peers) > 3 || q.To <= q.From || q.To-q.From > 300000 {
		return empty, ErrLongTrace
	}
	seen, joins := map[string]bool{}, map[string]bool{}
	group := TraceGroup{Format: "lk-traces-v1", Duration: q.To - q.From}
	total := 0
	for _, peer := range peers {
		if peer == "" || seen[peer] {
			return empty, ErrSameJoin
		}
		seen[peer] = true
		q.Focus = peer
		q.Replay = true
		local := map[string]bool{}
		trace, err := replay(ctx, db, q, local)
		if err != nil {
			return empty, err
		}
		if len(trace.Rows) == 0 {
			return empty, ErrEmptyTrace
		}
		for id := range local {
			if joins[id] {
				return empty, ErrSameJoin
			}
			joins[id] = true
		}
		total += len(trace.Rows)
		if trace.Partial || total > 12000 {
			return empty, ErrLongTrace
		}
		group.Traces = append(group.Traces, trace)
	}
	return group, nil
}

func replay(ctx context.Context, db store.Store, q store.Query, joins map[string]bool) (Trace, error) {
	out := Trace{Format: "lk-trace-v1", Duration: q.To - q.From, Rows: []TracePoint{}}
	partial, err := db.Scan(ctx, q, func(e store.Record) {
		if joins != nil && e.Origin == "client" && e.JoinID != "" {
			joins[e.JoinID] = true
		}
		if len(out.Rows) >= 12000 {
			out.Partial = true
			return
		}
		r := TracePoint{At: e.At - q.From, Kind: e.Kind, Origin: e.Origin, Duration: e.Duration}
		switch e.Kind {
		case "clockSync":
			shift, ok := e.ClockEstimate()
			if !ok {
				return
			}
			r.Duration = 0
			r.Detail = &Detail{Clock: shift, Uncertainty: e.Duration}
		case "sample", "networkTrace":
			if e.Dir != "up" && e.Dir != "down" || e.Source == "data" || e.Source == "signal" {
				return
			}
			r.Dir = e.Dir
			r.Bytes = e.Bytes
			r.Packets = e.Packets
			r.Lost = e.Lost
			r.Nacks = e.Nacks
			r.PLI = e.PLI
			r.RTX = e.RTX
			r.RTT = e.RTT
			r.Jitter = e.Jitter
			if e.Kind == "networkTrace" {
				var d Detail
				if json.Unmarshal([]byte(e.Reason), &d) == nil {
					r.Detail = &d
				}
			}
		case "connected", "signalReconnecting", "reconnecting", "reconnected", "disconnected", "participant_resumed", "resume_failed", "full_reconnect", "resume_start", "ws_reconnect":
		case "network", "appState", "quality", "rtcstats.oniceconnectionstatechange", "rtcstats.onconnectionstatechange":
			switch e.Reason {
			case "online", "offline", "wifi", "cellular", "none", "active", "background", "inactive", "poor", "lost", "good", "excellent", "failed", "connected", "disconnected", "checking", "completed":
				r.Reason = e.Reason
			default:
				return
			}
		default:
			return
		}
		out.Rows = append(out.Rows, r)
	})
	out.Partial = out.Partial || partial
	sort.SliceStable(out.Rows, func(i, j int) bool { return out.Rows[i].At < out.Rows[j].At })
	return out, err
}
