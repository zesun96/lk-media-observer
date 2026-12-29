package telemetry

import "regexp"

var attemptJoin = regexp.MustCompile(`^[a-zA-Z0-9_-]{8,96}$`)
var attemptVersion = regexp.MustCompile(`^[a-zA-Z0-9_.+-]{1,48}$`)

func ValidAttemptID(id string) bool { return attemptJoin.MatchString(id) }

// A pre-admission grant is not evidence of room membership. These records
// carry neither room nor participant identifiers and accept no raw errors.
func (e Row) ValidAttempt() bool {
	if e.Kind != "joinAttempt" || e.Origin != "client" || !ValidAttemptID(e.JoinID) ||
		e.ID != e.JoinID+"-try-"+e.Source || e.At <= 0 || e.Duration < 0 || e.Duration > 86400000 ||
		!attemptVersion.MatchString(e.Version) {
		return false
	}
	switch e.Platform {
	case "web", "rn", "android", "ios", "cpp", "other":
	default:
		return false
	}
	switch e.Source {
	case "started":
		if e.Duration != 0 || e.Reason != "" {
			return false
		}
	case "connected", "cancelled":
		if e.Reason != "" {
			return false
		}
	case "failed":
		switch e.Reason {
		case "timeout", "authorization", "offline", "transport", "unknown":
		default:
			return false
		}
	default:
		return false
	}
	return e == (Row{Kind: e.Kind, ID: e.ID, Origin: e.Origin, JoinID: e.JoinID, At: e.At, Source: e.Source, Duration: e.Duration, Platform: e.Platform, Version: e.Version, Reason: e.Reason})
}
