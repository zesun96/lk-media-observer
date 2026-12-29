package httpapi

import (
	"bytes"
	"encoding/json"
	"net/http/httptest"
	"testing"
	"time"

	"lk-media-observer/internal/config"
	"lk-media-observer/internal/report"
	"lk-media-observer/internal/store"
	"lk-media-observer/internal/telemetry"
)

func TestAttemptAuthorizationAndVisibility(t *testing.T) {
	db, err := store.OpenJournal("")
	if err != nil {
		t.Fatal(err)
	}
	cfg := config.Config{IngestKey: telemetry.NewID(), AdminKey: telemetry.NewID(), WebDir: t.TempDir()}
	h := New(cfg, db)
	request := func(path, key string, body any, status int) []byte {
		t.Helper()
		raw, _ := json.Marshal(body)
		method := "POST"
		if body == nil {
			method = "GET"
		}
		req := httptest.NewRequest(method, path, bytes.NewReader(raw))
		req.Header.Set("Authorization", "Bearer "+key)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		if w.Code != status {
			t.Fatalf("%s: want status %d, got %d", path, status, w.Code)
		}
		return w.Body.Bytes()
	}
	token := func(s scope) string {
		var v struct{ Token string }
		if json.Unmarshal(request("/api/token", cfg.IngestKey, s, 200), &v) != nil || v.Token == "" {
			t.Fatal("missing scoped token")
		}
		return v.Token
	}
	const id = "a-single-join"
	for _, s := range []scope{{JoinID: id}, {Purpose: "attempt", JoinID: id, Room: "RM"}, {Purpose: "attempt", JoinID: id, Peer: "PA"}, {Purpose: "unexpected", JoinID: id}, {Purpose: "attempt", JoinID: "bad"}} {
		request("/api/token", cfg.IngestKey, s, 400)
	}
	grant := token(scope{Purpose: "attempt", JoinID: id})
	normal := token(scope{Room: "RM_test", Peer: "PA_guest", JoinID: id})
	now := time.Now().UnixMilli() - 3000
	row := func(join, source string) telemetry.Row {
		e := telemetry.Row{Origin: "client", Kind: "joinAttempt", At: now, JoinID: join, ID: join + "-try-" + source, Version: "2.21.0", Platform: "web", Source: source}
		if source != "started" {
			e.At += 1000
			e.Duration = 1000
		}
		if source == "failed" {
			e.Reason = "timeout"
		}
		return e
	}
	begin, failed := row(id, "started"), row(id, "failed")
	media := telemetry.Row{Origin: "client", Kind: "connected", Room: "RM_test", Peer: "PA_guest", JoinID: id}
	request("/api/ingest", grant, []telemetry.Row{media}, 403)
	request("/api/ingest", normal, []telemetry.Row{begin}, 403)
	request("/api/ingest", grant, []telemetry.Row{row("another-user", "failed")}, 403)
	bad := begin
	bad.Kind = "sample"
	request("/api/ingest", grant, []telemetry.Row{bad}, 403)
	for _, change := range []func(*telemetry.Row){
		func(e *telemetry.Row) { e.Track = "TR" },
		func(e *telemetry.Row) { e.PeerName = "Guest" },
		func(e *telemetry.Row) { e.Node = "node" },
		func(e *telemetry.Row) { e.Reason = "wss://private.invalid" },
		func(e *telemetry.Row) { e.Version = "an arbitrary value" },
		func(e *telemetry.Row) { e.Duration = -1 },
		func(e *telemetry.Row) { e.ID = "other" },
		func(e *telemetry.Row) { e.Bytes = 1 },
		func(e *telemetry.Row) { e.Platform = "personal-data" },
	} {
		v := failed
		change(&v)
		request("/api/ingest", grant, []telemetry.Row{v}, 400)
	}
	for range 2 {
		request("/api/ingest", grant, []telemetry.Row{failed, begin}, 204)
	}
	request("/api/ingest", cfg.IngestKey, []telemetry.Row{
		row("open-attempt", "started"), row("cancel-attempt", "cancelled"),
		row("inconsistent-attempt", "failed"), row("inconsistent-attempt", "connected"),
		row("successful-attempt", "connected"),
	}, 204)
	var r report.Report
	request("/api/report", "", nil, 401)
	if err = json.Unmarshal(request("/api/report", cfg.AdminKey, nil, 200), &r); err != nil {
		t.Fatal(err)
	}
	a := r.Attempts
	if a == nil || a.Total != 5 || a.Connected != 1 || a.Failed != 1 || a.Cancelled != 1 || a.Unconfirmed != 2 || a.Partial || len(r.Rooms) != 0 || len(r.Events) != 0 {
		t.Fatalf("attempts=%+v, rooms=%d", a, len(r.Rooms))
	}
	request("/api/ingest", normal, []telemetry.Row{media}, 204)
	var detail report.Report
	if err = json.Unmarshal(request("/api/report?room=RM_test", cfg.AdminKey, nil, 200), &detail); err != nil || detail.Attempts != nil || len(detail.Rooms) != 1 || len(detail.Events) != 1 {
		t.Fatal("room scope leaked")
	}
}
