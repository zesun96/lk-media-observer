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
	VideoPaths                   *PlaybackPaths       `json:",omitempty"`
	AudioPaths                   *PlaybackPaths       `json:",omitempty"`
	LongGaps                     *PlaybackGaps        `json:",omitempty"`
	Recovery                     *PlaybackRecovery    `json:",omitempty"`
	Concealment                  *PlaybackConcealment `json:",omitempty"`
	video, audio                 selectedPath
}

// PlaybackConcealment counts sampling windows with replaced audio on a selected path.
// MaxMs is the largest estimated total within a single sampling window.
// Each viewer can report only the worst gallery input every five seconds.
type PlaybackConcealment struct {
	A, B  int
	C     int `json:",omitempty"`
	MaxMs int64
}

// PlaybackPaths counts each viewer's most recent valid choice in the
// window. A gallery can render different publishers through different legs.
type PlaybackPaths struct {
	A, B, Mixed int
	C           int `json:",omitempty"`
}

// PlaybackRecovery measures restored redundancy on a client clock.
// Old reports without a duration leave this field absent.
type PlaybackRecovery struct {
	Samples int
	MaxMs   int64
}

// PlaybackGaps counts completed, rate-limited observations per viewer.
// Multiple tiles can stall together and older SDKs send no such samples.
type PlaybackGaps struct {
	Background, LateTimer, InputGap, OutputGap int
	MaxMs                                      int64
}

func (p *Playback) recordGap(row telemetry.Row) bool {
	if row.Source != "video" || row.Duration < 450 || row.Duration > 86400000 || row.At <= 0 {
		return false
	}
	var gaps PlaybackGaps
	if p.LongGaps != nil {
		gaps = *p.LongGaps
	}
	switch row.Reason {
	case "background":
		gaps.Background++
	case "late-timer":
		gaps.LateTimer++
	case "input-gap":
		gaps.InputGap++
	case "output-gap":
		gaps.OutputGap++
	default:
		return false
	}
	gaps.MaxMs = max(gaps.MaxMs, row.Duration)
	p.LongGaps = &gaps
	p.VideoViewers = 1
	p.MaxFrameGapMs = max(p.MaxFrameGapMs, row.Duration)
	return true
}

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
	case "C":
		(*p).C++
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
	if c := other.Concealment; c != nil {
		if p.Concealment == nil {
			p.Concealment = new(PlaybackConcealment)
		}
		p.Concealment.A += c.A
		p.Concealment.B += c.B
		p.Concealment.C += c.C
		p.Concealment.MaxMs = max(p.Concealment.MaxMs, c.MaxMs)
	}
	if r := other.Recovery; r != nil {
		if p.Recovery == nil {
			p.Recovery = new(PlaybackRecovery)
		}
		p.Recovery.Samples += r.Samples
		p.Recovery.MaxMs = max(p.Recovery.MaxMs, r.MaxMs)
	}
	if g := other.LongGaps; g != nil {
		if p.LongGaps == nil {
			p.LongGaps = new(PlaybackGaps)
		}
		p.LongGaps.Background += g.Background
		p.LongGaps.LateTimer += g.LateTimer
		p.LongGaps.InputGap += g.InputGap
		p.LongGaps.OutputGap += g.OutputGap
		p.LongGaps.MaxMs = max(p.LongGaps.MaxMs, g.MaxMs)
	}
}

func (g *group) recordPlayback(row telemetry.Row) {
	tag, _, width := protectedTag(row.JoinID)
	if width == 0 || row.Origin != "client" || row.Peer == "" {
		return
	}
	validPath := row.Reason == "A" || row.Reason == "B" || (width == 3 && row.Reason == "C")
	p := g.playback[tag]
	switch row.Kind {
	case "playbackConcealment":
		if row.Source != "audio" || row.At <= 0 || !validPath ||
			row.Duration < 100 || row.Duration > 1500 {
			return
		}
		if p.Concealment == nil {
			p.Concealment = new(PlaybackConcealment)
		}
		if row.Reason == "A" {
			p.Concealment.A++
		} else if row.Reason == "B" {
			p.Concealment.B++
		} else {
			p.Concealment.C++
		}
		p.Concealment.MaxMs = max(p.Concealment.MaxMs, row.Duration)
	case "playbackRecovery":
		if row.Source != "" || row.Reason != "restored" || row.Duration < 1 || row.Duration > 86400000 || row.At <= 0 {
			return
		}
		if p.Recovery == nil {
			p.Recovery = new(PlaybackRecovery)
		}
		p.Recovery.Samples++
		p.Recovery.MaxMs = max(p.Recovery.MaxMs, row.Duration)
	case "playbackLongGap":
		if !p.recordGap(row) {
			return
		}
	case "playbackSelection", "playbackSelectionSample":
		if row.At <= 0 || row.Duration != 0 || (!validPath && row.Reason != "mixed") {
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
		if !validPath {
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
