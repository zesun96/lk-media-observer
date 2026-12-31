package report

import (
	"context"
	"sort"

	"lk-media-observer/internal/store"
	"lk-media-observer/internal/telemetry"
)

// Analyze computes a report for the requested room or the list of active rooms.
func Analyze(ctx context.Context, db store.Store, q store.Query) (Report, error) {
	peer := q.Focus
	// Use five-second multiples and aim for about 160 points per chart.
	q.Step = max(5000, ((q.To-q.From)/160+4999)/5000*5000)
	out := Report{
		From: q.From, To: q.To, Step: q.Step,
		Rooms: []*summary{}, Events: []telemetry.Row{}, PeerNames: map[string]string{},
		Edges: []*edge{}, Points: []*point{}, Alerts: []alert{},
	}
	groups := map[string]*group{}
	streams := map[string]*details{}
	people := newDirectory()
	var events []telemetry.Row

	partial, err := db.Scan(ctx, q, func(e store.Record) {
		if e.Bucket {
			if d := streams[e.Origin]; d != nil {
				d.add(e, out.Step)
			}
			return
		}
		if q.Room != "" && e.Room == q.Room {
			people.observe(e.Row)
		}
		if e.ContextOnly {
			return
		}
		g := groups[e.Room]
		if g == nil {
			g = &group{
				summary: summary{Room: e.Room, First: e.At},
				peers:   map[string]bool{}, clients: map[string]bool{},
				joins: map[string]bool{}, linked: map[string]bool{},
				focusJoins: map[string]bool{}, delivery: map[string]queueHealth{},
				reconnects: map[string]int64{},
			}
			groups[e.Room] = g
		}
		if e.Name != "" {
			g.Name = e.Name
		}
		if e.Node != "" {
			g.Node = e.Node
		}
		g.First = min(g.First, e.At)
		if e.FirstAt > 0 {
			g.First = min(g.First, e.FirstAt)
		}
		g.Last = max(g.Last, e.At)
		if e.Peer != "" {
			g.peers[e.Peer] = true
			if e.Origin == "client" {
				g.clients[e.Peer] = true
				if e.JoinID != "" {
					g.joins[e.JoinID] = true
					switch e.Kind {
					case "playbackConcealment", "playbackRecovery", "playbackLongGap", "playbackSwitch", "playbackState", "playbackSelection", "playbackSelectionSample":
						g.recordPlayback(e.Row)
					}
					g.linked[e.Peer] = true
					if e.Peer == peer {
						g.focusJoins[e.JoinID] = true
					}
				}
			}
		}
		if e.Delivery != nil {
			if e.Delivery.Snapshots > 0 && e.JoinID != "" {
				g.delivery[e.JoinID] = queueHealth{Delivery: *e.Delivery}
			}
			return
		}
		if e.Kind != "sample" {
			if e.Kind == "participant_resumed" {
				g.resumes++
			}
			if q.Room != "" && e.Kind != "playbackSelectionSample" && !(e.Kind == "playbackState" && e.Reason == "checkpoint") {
				e.PeerName = "" // Return names once per SID, outside the event payload.
				events = append(events, e.Row)
			}
			if e.Kind == "reconnecting" || e.Kind == "signalReconnecting" {
				// A single recovery can escalate from signaling to media.
				scope := "sid/" + e.Peer
				if e.JoinID != "" {
					scope = "join/" + e.JoinID
				}
				key := scope + "/" + e.Reason
				if e.Reason == "" {
					key = e.ID
				}
				g.reconnects[key] = e.At
			}
			return
		}
		if q.Origin != "" && e.Origin != q.Origin {
			return
		}
		if e.Origin == "sfu" {
			g.add(e)
		} else {
			g.client.add(e)
		}
		if q.Room == "" || (peer != "" && peer != e.Peer) {
			return
		}
		d := streams[e.Origin]
		if d == nil {
			d = &details{edges: map[[3]string]*edge{}, points: map[int64]*point{}}
			streams[e.Origin] = d
		}
		d.add(e, out.Step)
	})
	if err != nil {
		return out, err
	}
	out.Partial = partial
	for _, g := range groups {
		g.Peers = len(g.peers)
		g.Clients = len(g.clients)
		// A full reconnect may change the participant SID within one client join.
		// Keep unlinked SIDs distinct and preserve the raw counts for inspection.
		g.ClientJoins = len(g.joins)
		g.Sessions = g.ClientJoins + g.Peers - len(g.linked)
		g.Reconnects = len(g.reconnects)
		if g.Reconnects == 0 {
			g.Reconnects = g.resumes
		}
		g.Origin = "sfu"
		if g.Samples == 0 {
			g.totals = g.client
			g.Origin = "client"
			if g.Samples == 0 {
				g.Origin = "events"
			}
		}
		out.Rooms = append(out.Rooms, &g.summary)
	}
	sort.Slice(out.Rooms, func(i, j int) bool {
		if out.Rooms[i].Last == out.Rooms[j].Last {
			return out.Rooms[i].Room < out.Rooms[j].Room
		}
		return out.Rooms[i].Last > out.Rooms[j].Last
	})
	if q.Room == "" && !partial {
		out.Meetings = protectedMeetings(groups)
	}
	if q.Room == "" {
		out.Attempts, err = attemptReport(ctx, db, q.From, q.To)
		if err != nil {
			return out, err
		}
	}
	g := groups[q.Room]
	if g == nil {
		return out, nil
	}
	for sid := range g.peers {
		people.attach(&out, sid)
		out.PeerSIDs = append(out.PeerSIDs, sid)
	}
	sort.Strings(out.PeerSIDs)
	d := streams[g.Origin]
	if d != nil {
		for _, x := range d.edges {
			x.Publisher = people.owners[x.Track].value
			people.attach(&out, x.Publisher)
			out.Edges = append(out.Edges, x)
		}
		sort.Slice(out.Edges, func(i, j int) bool { return out.Edges[i].Down+out.Edges[i].Up > out.Edges[j].Down+out.Edges[j].Up })
		for _, p := range d.points {
			out.Points = append(out.Points, p)
		}
		sort.Slice(out.Points, func(i, j int) bool { return out.Points[i].At < out.Points[j].At })
	}
	out.correlate(events, peer, g)
	return out, nil
}
