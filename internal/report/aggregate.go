package report

import (
	"encoding/json"

	"lk-media-observer/internal/store"
	"lk-media-observer/internal/telemetry"
)

type totals struct {
	Up, Down, RTX, Padding, Packets, Lost, Nacks, PLI, Samples int64
	RTT, Jitter                                                float64
}

func (t *totals) add(e store.Record) {
	b := e.Bytes + e.RTX + e.Padding
	if e.Dir == "up" {
		t.Up += b
	} else {
		t.Down += b
		t.RTX += e.RTX
		t.Padding += e.Padding
	}
	t.Packets += e.Packets
	t.Lost += e.Lost
	t.Nacks += e.Nacks
	t.PLI += e.PLI
	t.Samples += max(1, e.Observations)
	t.RTT = max(t.RTT, e.RTT)
	t.Jitter = max(t.Jitter, e.Jitter)
}

type summary struct {
	Room, Name, Node, Origin   string
	First, Last                int64
	Peers, Clients, Reconnects int
	Sessions, ClientJoins      int
	totals
}

type group struct {
	summary
	client         totals
	peers, clients map[string]bool
	joins, linked  map[string]bool
	focusJoins     map[string]bool
	delivery       map[string]queueHealth
	reconnects     map[string]int64
	playback       map[string]Playback
	resumes        int
}

type edge struct {
	Peer, Track, Publisher, Dir, Source, Platform string
	Width, Height, At                             int64
	FPS                                           float64
	Layers                                        map[string]int64
	totals
}

type point struct {
	At int64
	totals
}

type alert struct {
	At                           int64
	Level, Title, Evidence, Peer string
}

// Report contains room totals, traffic, and correlated diagnostic events.
type Report struct {
	From, To, Step int64
	Partial        bool
	Rooms          []*summary
	Meetings       []Meeting      `json:",omitempty"`
	Attempts       *AttemptReport `json:",omitempty"`
	Delivery       *Delivery      `json:",omitempty"`
	PeerNames      map[string]string
	PeerSIDs       []string `json:",omitempty"`
	Edges          []*edge
	Events         []telemetry.Row
	Points         []*point
	Alerts         []alert
}

type details struct {
	edges  map[[3]string]*edge
	points map[int64]*point
}

func (d *details) add(e store.Record, step int64) {
	if !e.Bucket {
		key := [3]string{e.Peer, e.Track, e.Dir}
		x := d.edges[key]
		if x == nil {
			x = &edge{Peer: e.Peer, Track: e.Track, Dir: e.Dir, Source: e.Source, Platform: e.Platform}
			d.edges[key] = x
		}
		x.add(e)
		if e.At >= x.At {
			x.Width = e.Width
			x.Height = e.Height
			x.FPS = e.FPS
			x.At = e.At
		}
		if e.Layers != "" {
			var l map[string]int64
			if json.Unmarshal([]byte(e.Layers), &l) == nil {
				if x.Layers == nil {
					x.Layers = map[string]int64{}
				}
				for k, v := range l {
					x.Layers[k] += v
				}
			}
		}
		if e.Observations > 0 {
			return
		}
	}
	bucket := e.At / step * step
	if d.points[bucket] == nil {
		d.points[bucket] = &point{At: bucket}
	}
	d.points[bucket].add(e)
}
