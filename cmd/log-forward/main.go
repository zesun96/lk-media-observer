// Read LiveKit JSON logs from stdin. Only forward recognized event fields.
package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"os"
	"strings"
	"time"
)

type line struct {
	Msg, Room, RoomID, ParticipantID, NodeID, SelectedNodeID, TrackID string
	TS                                                                float64
	ReconnectReason                                                   any
	Reconnect                                                         bool
	Reason                                                            string
}

func convert(b []byte) map[string]any {
	var l line
	if json.Unmarshal(b, &l) != nil || l.RoomID == "" {
		return nil
	}
	var kind, reason string
	switch l.Msg {
	case "resuming RTC session":
		kind = "resume_start"
	case "could not resume participant":
		kind = "resume_failed"
	case "new client WS connected":
		if !l.Reconnect {
			return nil
		}
		kind = "ws_reconnect"
		if l.ReconnectReason != nil {
			reason = fmt.Sprint(l.ReconnectReason)
		}
	case "removing duplicate participant":
		kind = "duplicate_identity"
	case "participant closing":
		kind = "closing"
		reason = l.Reason
	default:
		if strings.Contains(l.Msg, "full reconnect") {
			kind = "full_reconnect"
		} else {
			return nil
		}
	}
	if l.NodeID == "" {
		l.NodeID = l.SelectedNodeID
	}
	return map[string]any{"at": int64(l.TS * 1e3), "room": l.RoomID, "peer": l.ParticipantID, "node": l.NodeID, "track": l.TrackID, "name": l.Room, "kind": kind, "reason": reason, "origin": "log"}
}
func main() {
	target := os.Getenv("OBSERVER_URL")
	key := os.Getenv("OBSERVER_INGEST_KEY")
	if target == "" || key == "" {
		log.Fatal("OBSERVER_URL and OBSERVER_INGEST_KEY are required")
	}
	s := bufio.NewScanner(os.Stdin)
	s.Buffer(make([]byte, 4096), 4<<20)
	c := http.Client{Timeout: 5 * time.Second}
	for s.Scan() {
		row := convert(s.Bytes())
		if row == nil {
			continue
		}
		b, _ := json.Marshal([]any{row})
		r, err := http.NewRequest("POST", strings.TrimRight(target, "/")+"/api/ingest", bytes.NewReader(b))
		if err != nil {
			log.Fatal(err)
		}
		r.Header.Set("Authorization", "Bearer "+key)
		r.Header.Set("Content-Type", "application/json")
		res, err := c.Do(r)
		if err != nil {
			log.Print(err)
			continue
		}
		res.Body.Close()
		if res.StatusCode != 204 {
			log.Println(res.Status)
		}
	}
	if s.Err() != nil {
		log.Fatal(s.Err())
	}
}
