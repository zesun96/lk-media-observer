package telemetry

import (
	"strings"
	"time"
	"unicode"
)

// Display names are optional and never derived from an identity or room name.
func cleanPeerName(name string) string {
	name = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) || unicode.In(r, unicode.Bidi_Control) {
			return -1
		}
		return r
	}, name)
	name = strings.TrimSpace(name)
	if len(name) <= 96 {
		return name
	}
	v := []rune(name)
	return string(v[:min(len(v), 96)])
}

// Prepare fills missing IDs and timestamps. It returns the first invalid
// record index or -1 when the whole batch can be stored.
func Prepare(rows []Row, now time.Time) int {
	timestamp := now.UnixMilli()
	earliest := now.Add(-14 * 24 * time.Hour).UnixMilli()
	latest := now.Add(5 * time.Minute).UnixMilli()
	seen := make(map[string]bool, len(rows))
	for i := range rows {
		e := &rows[i]
		if e.Kind == "joinAttempt" && !e.ValidAttempt() {
			return i
		}
		if e.Peer == "" || e.Kind == "sample" || e.Kind == "networkTrace" || e.Origin == "log" {
			e.PeerName = ""
		} else if e.PeerName != "" {
			e.PeerName = cleanPeerName(e.PeerName)
		}
		if e.At == 0 {
			e.At = timestamp
		}
		if e.ID == "" {
			e.ID = NewID()
		}
		if e.At < earliest || e.At > latest || seen[e.ID] || !e.valid() {
			return i
		}
		seen[e.ID] = true
	}
	return -1
}

func (e *Row) valid() bool {
	if e.Kind == "joinAttempt" {
		return e.ValidAttempt()
	}
	if e.Room == "" || e.Kind == "" || len(e.ID) > 192 {
		return false
	}
	if e.Kind == "networkTrace" && (e.Origin != "client" || e.Peer == "" || e.Track == "" || e.JoinID == "" || e.Dir != "down" && e.Dir != "up") {
		return false
	}
	switch e.Origin {
	case "sfu", "client":
		if e.Kind == "sample" && (e.Track == "" || e.Peer == "" || (e.Dir != "down" && e.Dir != "up")) {
			return false
		}
	case "webhook", "log":
		if e.Kind == "sample" {
			return false
		}
	default:
		return false
	}
	size := len(e.Room) + len(e.Name) + len(e.Kind) + len(e.Track) + len(e.Peer) +
		len(e.JoinID) + len(e.Publisher) + len(e.Platform) + len(e.Version) +
		len(e.Node) + len(e.Source) + len(e.Dir) + len(e.Reason) + len(e.Layers)
	for _, value := range [...]int64{e.Bytes, e.RTX, e.Padding, e.Lost, e.Packets, e.Duration, e.PLI, e.Nacks} {
		if value < 0 || value > 1<<38 {
			return false
		}
	}
	return size <= 2048 && e.RTT >= 0 && e.Jitter >= 0
}
