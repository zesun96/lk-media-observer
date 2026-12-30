package report

import (
	"regexp"
	"sort"
	"strings"
)

// Meeting summarizes a connected set of physical rooms. Traffic is charged
// per transport, admissions once per browser. No admission tag leaves this view.
type Meeting struct {
	ID         string
	Legs       []Leg
	Admissions int
	Paired     int
	Up, Down   int64
	Playback   *Playback `json:",omitempty"`
}

type Leg struct {
	Room string
	Path string
}

var dualJoin = regexp.MustCompile(`^md1_([a-zA-Z0-9_-]{22})_([AB])_[0-9a-f]{32}$`)

// Joining separate rooms requires matching tags on opposite paths. A name can be reused
// by any number of meetings, and older uploads carry no pairing evidence.
func dualMeetings(groups map[string]*group) []Meeting {
	type tagRooms struct{ a, b []string }
	tags := map[string]*tagRooms{}
	paths := map[string]string{}
	members := map[string]map[string]string{}
	for room, g := range groups {
		if room == "" || !strings.HasPrefix(g.Name, "lm-p-") {
			continue
		}
		for id := range g.joins {
			m := dualJoin.FindStringSubmatch(id)
			if m == nil {
				continue
			}
			if p := paths[room]; p != "" && p != m[2] {
				paths[room] = "conflict"
				break
			}
			paths[room] = m[2]
			if members[room] == nil {
				members[room] = map[string]string{}
			}
			members[room][m[1]] = m[2]
		}
	}
	for room, set := range members {
		if paths[room] == "conflict" {
			continue
		}
		for tag, path := range set {
			t := tags[tag]
			if t == nil {
				t = &tagRooms{}
				tags[tag] = t
			}
			if path == "A" {
				t.a = append(t.a, room)
			} else {
				t.b = append(t.b, room)
			}
		}
	}
	parent := map[string]string{}
	root := func(id string) string {
		if parent[id] == "" {
			parent[id] = id
		}
		for parent[id] != id {
			parent[id] = parent[parent[id]]
			id = parent[id]
		}
		return id
	}
	for _, t := range tags {
		if len(t.a) == 0 || len(t.b) == 0 {
			continue
		}
		first := t.a[0]
		same := func(sid string) bool { return groups[sid].Name == groups[first].Name }
		ok := true
		both := append(t.a, t.b...)
		for _, r := range both {
			if !same(r) {
				ok = false
				break
			}
		}
		if !ok {
			continue
		}
		for _, r := range both {
			parent[root(r)] = root(first)
		}
	}
	// A site can be down before anyone arrives. Surface authenticated
	// playback evidence from the surviving leg without inventing a pair
	// or merging other one-sided sessions with the same room name.
	for room, group := range groups {
		if paths[room] != "A" && paths[room] != "B" {
			continue
		}
		for tag := range group.playback {
			if _, ok := members[room][tag]; ok {
				root(room)
				break
			}
		}
	}
	sets := map[string][]string{}
	for sid := range parent {
		p := root(sid)
		sets[p] = append(sets[p], sid)
	}
	var out []Meeting
	for _, sids := range sets {
		sort.Strings(sids)
		m := Meeting{ID: "dual-" + sids[0]}
		seen := map[string]int{}
		type viewer struct {
			measured     bool
			video, audio selectedPath
		}
		viewers := map[string]viewer{}
		for _, sid := range sids {
			g := groups[sid]
			m.Up += g.Up
			m.Down += g.Down
			m.Legs = append(m.Legs, Leg{Room: sid, Path: paths[sid]})
			for tag, path := range members[sid] {
				if p, ok := g.playback[tag]; ok {
					if m.Playback == nil {
						m.Playback = &Playback{}
					}
					m.Playback.merge(p)
					record := viewers[tag]
					record.measured = record.measured || p.VideoViewers > 0
					record.video.merge(p.video)
					record.audio.merge(p.audio)
					viewers[tag] = record
				}
				if path == "A" {
					seen[tag] |= 1
				} else {
					seen[tag] |= 2
				}
			}
		}
		m.Admissions = len(seen)
		for _, record := range viewers {
			m.Playback.Viewers++
			record.video.count(&m.Playback.VideoPaths)
			record.audio.count(&m.Playback.AudioPaths)
			if record.measured {
				m.Playback.VideoViewers++
			}
		}
		for _, bits := range seen {
			if bits == 3 {
				m.Paired++
			}
		}
		sort.SliceStable(m.Legs, func(i, j int) bool { return m.Legs[i].Path < m.Legs[j].Path })
		out = append(out, m)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}
