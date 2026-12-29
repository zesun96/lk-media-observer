package httpapi

import (
	"context"
	"errors"
	"log"
	"net/http"
	"strconv"
	"time"

	"lk-media-observer/internal/demo"
	"lk-media-observer/internal/report"
	"lk-media-observer/internal/store"
)

func (a *server) report(w http.ResponseWriter, r *http.Request) {
	if a.cfg.AdminKey != "" && !equal(a.cfg.AdminKey, bearer(r)) && !a.trustedRequest(r) {
		http.Error(w, "unauthorized", 401)
		return
	}
	select {
	case a.busy <- struct{}{}:
		defer func() { <-a.busy }()
	default:
		http.Error(w, "busy", 429)
		return
	}
	p := r.URL.Query()
	to, err := strconv.ParseInt(p.Get("to"), 10, 64)
	if err != nil {
		to = time.Now().UnixMilli() + 1
	}
	from, err := strconv.ParseInt(p.Get("from"), 10, 64)
	if err != nil {
		from = to - time.Hour.Milliseconds()
	}
	if from <= 0 || to <= from || to-from > 86400000 {
		http.Error(w, "range must be within one day", 400)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 45*time.Second)
	defer cancel()
	db := a.db
	if p.Get("demo") == "1" {
		a.preview.Lock()
		if a.example == nil || time.Since(a.previewAt) > 2*time.Minute {
			a.example = demo.New()
			a.previewAt = time.Now()
		}
		db = a.example
		a.preview.Unlock()
	}
	origin := p.Get("origin")
	if r.URL.Path == "/api/replay" {
		if p.Get("room") == "" || p.Get("peer") == "" || to-from > 300000 {
			http.Error(w, "room, peer and a window of at most 300 seconds are required", 400)
			return
		}
		q := store.Query{From: from, To: to, Room: p.Get("room"), Focus: p.Get("peer"), Replay: true}
		if len(p["peer"]) > 1 {
			group, err := report.ReplayGroup(ctx, db, q, p["peer"])
			switch {
			case errors.Is(err, report.ErrSameJoin):
				http.Error(w, "duplicate admission", 409)
			case errors.Is(err, report.ErrLongTrace):
				http.Error(w, "reduce selection", 413)
			case errors.Is(err, report.ErrEmptyTrace):
				http.Error(w, "missing observations", 404)
			case err != nil:
				http.Error(w, "trace unavailable", 503)
			default:
				w.Header().Set("Content-Disposition", `attachment; filename="network-traces.json"`)
				respond(w, group)
			}
			return
		}
		trace, err := report.Replay(ctx, db, q)
		if err != nil {
			http.Error(w, "trace unavailable", 503)
			return
		}
		if len(trace.Rows) == 0 {
			http.Error(w, "no matching observations", 404)
			return
		}
		w.Header().Set("Content-Disposition", `attachment; filename="network-trace.json"`)
		respond(w, trace)
		return
	}
	if origin != "" && origin != "sfu" && origin != "client" {
		http.Error(w, "invalid source", 400)
		return
	}
	data, err := report.Analyze(ctx, db, store.Query{From: from, To: to, Room: p.Get("room"), Origin: origin, Focus: p.Get("peer")})
	if err != nil {
		log.Printf("query: %v", err)
		http.Error(w, "query failed", 503)
		return
	}
	respond(w, data)
}
