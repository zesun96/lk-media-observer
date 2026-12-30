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
