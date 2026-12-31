package report

import (
	"math/bits"
	"regexp"
	"sort"
	"strings"
)

// Meeting summarizes a connected set of physical rooms. Traffic is charged
// per transport, admissions once per browser. No admission tag leaves this view.
type Meeting struct {
	ID            string
	Legs          []Leg
	Admissions    int
	Paired        int // Admissions seen on at least two different paths.
	ExpectedPaths int
	Tripled       int
	Up, Down      int64
	Playback      *Playback `json:",omitempty"`
}

type Leg struct {
	Room string
	Path string
}

var protectedJoin = regexp.MustCompile(`^md([13])_([a-zA-Z0-9_-]{22})_([ABC])_[0-9a-f]{32}$`)

// Keep the mode in the internal key even for partial uploads. A missing C
// record must never downgrade a three-path login to a completed pair.
func protectedTag(id string) (tag, path string, width int) {
	m := protectedJoin.FindStringSubmatch(id)
	if m == nil || (m[1] == "1" && m[3] == "C") {
		return "", "", 0
	}
	width = 2
	if m[1] == "3" {
		width = 3
	}
	return m[1] + m[2], m[3], width
}

func pathBit(path string) uint8 {
	return 1 << (path[0] - 'A')
}

// Joining separate rooms requires matching tags on distinct paths. A name can be reused
// by any number of meetings, and older uploads carry no pairing evidence.
func protectedMeetings(groups map[string]*group) []Meeting {
	type tagRooms struct {
		rooms []string
		paths uint8
	}
	tags := map[string]*tagRooms{}
	paths := map[string]string{}
	widths := map[string]int{}
	members := map[string]map[string]string{}
	for room, g := range groups {
		if room == "" || !strings.HasPrefix(g.Name, "lm-p-") {
			continue
		}
		for id := range g.joins {
			tag, path, width := protectedTag(id)
			if width == 0 {
				continue
			}
			if p := paths[room]; p != "" && (p != path || widths[room] != width) {
				paths[room] = "conflict"
				break
			}
			paths[room], widths[room] = path, width
			if members[room] == nil {
				members[room] = map[string]string{}
			}
			members[room][tag] = path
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
			t.rooms = append(t.rooms, room)
			t.paths |= pathBit(path)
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
		if bits.OnesCount8(t.paths) < 2 {
			continue
		}
		first := t.rooms[0]
		same := func(sid string) bool { return groups[sid].Name == groups[first].Name }
		ok := true
		for _, r := range t.rooms {
			if !same(r) {
				ok = false
				break
			}
		}
		if !ok {
			continue
		}
		for _, r := range t.rooms {
			parent[root(r)] = root(first)
		}
	}
	// A site can be down before anyone arrives. Surface authenticated
	// playback evidence from the surviving leg without inventing a pair
	// or merging other one-sided sessions with the same room name.
	for room, group := range groups {
		if paths[room] == "" || paths[room] == "conflict" {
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
		m := Meeting{ID: "dual-" + sids[0], ExpectedPaths: widths[sids[0]]}
		if m.ExpectedPaths == 3 {
			m.ID = "triple-" + sids[0]
		}
		seen := map[string]uint8{}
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
				seen[tag] |= pathBit(path)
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
		for _, mask := range seen {
			if mask == 7 {
				m.Tripled++
			}
			if bits.OnesCount8(mask) >= 2 {
				m.Paired++
			}
		}
		sort.SliceStable(m.Legs, func(i, j int) bool { return m.Legs[i].Path < m.Legs[j].Path })
		out = append(out, m)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}
