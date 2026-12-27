package telemetry

import (
	"crypto/rand"
	"encoding/hex"
	"strings"
)

// Row represents a single observation. Bytes, RTX and padding are disjoint deltas. Times are in milliseconds.
type Row struct {
	ID        string  `json:"id,omitempty"`
	Room      string  `json:"room,omitempty"`
	Name      string  `json:"name,omitempty"`
	Peer      string  `json:"peer,omitempty"`
	PeerName  string  `json:"peerName,omitempty"`
	Publisher string  `json:"publisher,omitempty"`
	JoinID    string  `json:"joinId,omitempty"`
	Track     string  `json:"track,omitempty"`
	Node      string  `json:"node,omitempty"`
	Kind      string  `json:"kind,omitempty"`
	Origin    string  `json:"origin,omitempty"`
	Dir       string  `json:"dir,omitempty"`
	Source    string  `json:"source,omitempty"`
	Reason    string  `json:"reason,omitempty"`
	Platform  string  `json:"platform,omitempty"`
	Version   string  `json:"version,omitempty"`
	Layers    string  `json:"layers,omitempty"`
	At        int64   `json:"at,omitempty"`
	Duration  int64   `json:"duration,omitempty"`
	Bytes     int64   `json:"bytes,omitempty"`
	RTX       int64   `json:"rtx,omitempty"`
	Padding   int64   `json:"padding,omitempty"`
	Packets   int64   `json:"packets,omitempty"`
	Lost      int64   `json:"lost,omitempty"`
	Nacks     int64   `json:"nacks,omitempty"`
	PLI       int64   `json:"pli,omitempty"`
	Width     int64   `json:"width,omitempty"`
	Height    int64   `json:"height,omitempty"`
	RTT       float64 `json:"rtt,omitempty"`
	Jitter    float64 `json:"jitter,omitempty"`
	FPS       float64 `json:"fps,omitempty"`
}

// NewID generates an identifier for observations without a producer-supplied ID.
func NewID() string {
	var b [16]byte
	rand.Read(b[:])
	return hex.EncodeToString(b[:])
}

// TraceFailure reports a failed rtcStats operation or connection state.
func (e Row) TraceFailure() bool {
	return e.Origin == "client" && strings.HasPrefix(e.Kind, "rtcstats.") &&
		(strings.HasSuffix(e.Kind, "OnFailure") || e.Reason == "failed")
}
