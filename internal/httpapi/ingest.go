package httpapi

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"log"
	"net/http"
	"strconv"
	"strings"
	"time"

	"lk-media-observer/internal/telemetry"
)

func (a *server) ingestion(w http.ResponseWriter, r *http.Request) {
	token := bearer(r)
	privileged := equal(a.cfg.IngestKey, token)
	var s scope
	if !privileged {
		v, sig, _ := strings.Cut(token, ".")
		b, err := base64.RawURLEncoding.DecodeString(v)
		if err != nil || !equal(a.sign(v), sig) || json.Unmarshal(b, &s) != nil || s.Exp <= time.Now().Unix() {
			a.rejected.Add(1)
			http.Error(w, "unauthorized", 401)
			return
		}
	}
	var rows []telemetry.Row
	if !read(w, r, &rows) {
		return
	}
	if len(rows) == 0 || len(rows) > 1000 {
		http.Error(w, "batch must have 1..1000 rows", 400)
		return
	}
	for i := range rows {
		e := &rows[i]
		if !privileged {
			if e.Room != s.Room || e.Peer != s.Peer || e.JoinID != s.JoinID || e.Origin != "client" || (e.Kind == "joinAttempt") != (s.Purpose == "attempt") {
				http.Error(w, "scope mismatch", 403)
				return
			}
			if s.Purpose == "attempt" {
				// The strict allowlist in telemetry.Prepare must see the entire
				// original record, including any forbidden client attributes.
				continue
			}
			e.Node = ""
			e.Name = ""
			if e.Kind != "connected" && e.Kind != "reconnected" && e.Kind != "participantNameChanged" {
				e.PeerName = ""
			}
		}
	}
	a.save(w, r, rows)
}

func (a *server) save(w http.ResponseWriter, r *http.Request, rows []telemetry.Row) {
	received := time.Now()
	if i := telemetry.Prepare(rows, received); i >= 0 {
		a.rejected.Add(1)
		http.Error(w, "invalid record at index "+strconv.Itoa(i), 400)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
	defer cancel()
	// Count only validated rows in an outstanding store call. A client may
	// still have unsent records outside this process.
	count := int64(len(rows))
	a.pendingRows.Add(count)
	err := a.db.Insert(ctx, rows)
	a.pendingRows.Add(-count)
	if err != nil {
		a.failures.Add(1)
		log.Printf("storage write: %v", err)
		http.Error(w, "storage unavailable", 503)
		return
	}
	for _, e := range rows {
		if e.Kind == "resume_failed" || e.Kind == "observertcIssue" || e.TraceFailure() || e.RTT >= 350 || e.Kind == "disconnected" && e.Duration > 0 {
			a.alerts.Add(1)
		}
	}
	a.accepted.Add(uint64(len(rows)))
	// Include processing time so a slow durable write cannot bias the
	// client's estimate of the difference between the two clocks.
	w.Header().Set("X-Observer-Received", strconv.FormatInt(received.UnixMilli(), 10))
	w.Header().Set("X-Observer-Time", strconv.FormatInt(time.Now().UnixMilli(), 10))
	w.WriteHeader(204)
}
