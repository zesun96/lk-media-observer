package report

import (
	"lk-media-observer/internal/telemetry"
	"strings"
)

// A directory belongs to exactly one room query. SIDs, never names, are keys.
// Older records can supply labels but cannot add participants to the window.
type directory struct {
	names, owners map[string]evidence
}

type evidence struct {
	value    string
	priority int
	at       int64
}

func newDirectory() directory {
	return directory{names: map[string]evidence{}, owners: map[string]evidence{}}
}

func remember(entries map[string]evidence, key, value string, priority int, at int64) {
	if key == "" || value == "" {
		return
	}
	old := entries[key]
	if old.priority > priority || old.priority == priority && (old.at > at || old.at == at && old.value >= value) {
		return
	}
	entries[key] = evidence{value: value, priority: priority, at: at}
}

func (d directory) observe(e telemetry.Row) {
	priority := 1
	if e.Origin == "sfu" || e.Origin == "webhook" {
		priority = 4
	}
	remember(d.names, e.Peer, e.PeerName, priority, e.At)

	// Signaling counters and the archived audio+video totals are not individual
	// publications. A receiving participant alone never identifies a sender.
	if e.Track == "" || e.Source == "signal" || e.Source == "data" ||
		e.Platform == "mesh-lab-import" || (e.Source == "audio+video" && strings.HasPrefix(e.Track, "aggregate-")) {
		return
	}
	owner := e.Publisher
	switch {
	case e.Kind == "track_published" && e.Peer != "":
		owner = e.Peer
		priority += 2
	case e.Kind == "sample" && e.Dir == "up" && e.Peer != "":
		owner = e.Peer
		priority++
	}
	remember(d.owners, e.Track, owner, priority, e.At)
}

func (d directory) attach(out *Report, peer string) {
	if n := d.names[peer].value; n != "" {
		out.PeerNames[peer] = n
	}
}
