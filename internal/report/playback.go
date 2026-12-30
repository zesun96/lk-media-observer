package report

import "lk-media-observer/internal/telemetry"

// Playback is client evidence for the selected time window. An absent
// report is unknown. The gap is measured between submitted video frames,
// never inferred from a physical connection lifetime or a signaling event.
type Playback struct {
	StartedSingle                int
	Viewers, VideoViewers        int
	Degraded, Restored           int
	VideoSwitches, AudioSwitches int
	MaxFrameGapMs                int64
	VideoPaths                   *PlaybackPaths `json:",omitempty"`
	AudioPaths                   *PlaybackPaths `json:",omitempty"`
	video, audio                 selectedPath
}

// PlaybackPaths counts each viewer's most recent valid choice in the
// window. A gallery can render different publishers through different legs.
type PlaybackPaths struct{ A, B, Mixed int }

type selectedPath struct {
	at    int64
	value string
}

func (s *selectedPath) merge(other selectedPath) {
	if other.at > s.at {
		*s = other
	} else if other.at == s.at && other.value != s.value && other.at > 0 {
		s.value = "mixed"
	}
}

func (s selectedPath) count(p **PlaybackPaths) {
	if s.at == 0 {
		return
	}
	if *p == nil {
		*p = &PlaybackPaths{}
	}
	switch s.value {
	case "A":
		(*p).A++
	case "B":
		(*p).B++
	case "mixed":
		(*p).Mixed++
	}
}

func (p *Playback) merge(other Playback) {
	p.StartedSingle += other.StartedSingle
	p.Degraded += other.Degraded
	p.Restored += other.Restored
	p.VideoSwitches += other.VideoSwitches
	p.AudioSwitches += other.AudioSwitches
	p.MaxFrameGapMs = max(p.MaxFrameGapMs, other.MaxFrameGapMs)
}

func (g *group) recordPlayback(row telemetry.Row) {
	m := dualJoin.FindStringSubmatch(row.JoinID)
	if m == nil || row.Origin != "client" || row.Peer == "" {
		return
	}
	tag := m[1]
	p := g.playback[tag]
	switch row.Kind {
	case "playbackSelection", "playbackSelectionSample":
		if row.At <= 0 || row.Duration != 0 || (row.Reason != "A" && row.Reason != "B" && row.Reason != "mixed") {
			return
		}
		choice := selectedPath{at: row.At, value: row.Reason}
		switch row.Source {
		case "video":
			p.video.merge(choice)
		case "audio":
			p.audio.merge(choice)
		default:
			return
		}
	case "playbackSwitch":
		if row.Reason != "A" && row.Reason != "B" {
			return
		}
		switch row.Source {
		case "video":
			p.VideoSwitches++
		case "audio":
			p.AudioSwitches++
		default:
			return
		}
	case "playbackState":
		if row.Duration < 0 || row.Duration > 86400000 || row.Source != "video" && (row.Source != "audio" || row.Duration != 0) {
			return
		}
		switch row.Reason {
		case "degraded":
			p.Degraded++
		case "restored":
			p.Restored++
		case "unprotected":
			p.StartedSingle++
		case "protected", "ended", "checkpoint":
		default:
			return
		}
		if row.Source == "video" {
			p.VideoViewers = 1
			p.MaxFrameGapMs = max(p.MaxFrameGapMs, row.Duration)
		}
	default:
		return
	}
	if g.playback == nil {
		g.playback = map[string]Playback{}
	}
	g.playback[tag] = p
}
