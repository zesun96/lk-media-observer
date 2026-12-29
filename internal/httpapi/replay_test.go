package httpapi

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"

	"lk-media-observer/internal/config"
	"lk-media-observer/internal/report"
	"lk-media-observer/internal/store"
	"lk-media-observer/internal/telemetry"
)

func TestReplayIsScopedAndRedacted(t *testing.T) {
	db, _ := store.OpenJournal("")
	rows := []telemetry.Row{
		{ID: "1", At: 5500, Peer: "private-a", Room: "private-room", JoinID: "private-join", Kind: "networkTrace", Dir: "down", Origin: "client", Packets: 10, Reason: `{"decoded":4,"extra":"private"}`},
		{ID: "2", At: 5600, Peer: "private-b", Room: "private-room", JoinID: "private-join", Kind: "reconnected", Reason: "private-reason", Origin: "client"},
		{ID: "3", At: 5700, Peer: "other", Room: "private-room", Origin: "client", Kind: "sample", Dir: "down", Bytes: 8888},
		{ID: "4", At: 5800, Peer: "private-a", Room: "private-room", Kind: "network", Origin: "client", Reason: "private-network"},
	}
	if err := db.Insert(t.Context(), rows); err != nil {
		t.Fatal(err)
	}
	h := New(config.Config{AdminKey: "admin", WebDir: t.TempDir()}, db)
	get := func(path, token string, code int) string {
		req := httptest.NewRequest("GET", path, nil)
		req.Header.Set("Authorization", "Bearer "+token)
		res := httptest.NewRecorder()
		h.ServeHTTP(res, req)
		if res.Code != code {
			t.Fatal(res.Code, res.Body)
		}
		return res.Body.String()
	}
	path := "/api/replay?from=5000&to=6000&room=private-room&peer=private-a"
	get(path, "", 401)
	get("/api/replay?from=5000&to=6000&room=private-room", "admin", 400)
	get("/api/replay?from=1&to=400000&room=R&peer=A", "admin", 400)
	raw := get(path, "admin", 200)
	get(path+"&peer=private-b", "admin", 409)
	get(path+"&peer=private-a", "admin", 409)
	get(path+"&peer=absent", "admin", 404)
	get(path+"&peer=other&peer=one&peer=two", "admin", 413)
	bundle := get(path+"&peer=other", "admin", 200)
	var group report.TraceGroup
	if json.Unmarshal([]byte(bundle), &group) != nil || group.Format != "lk-traces-v1" || len(group.Traces) != 2 || group.Traces[0].Rows[0].At != 500 || group.Traces[1].Rows[0].At != 700 || strings.Contains(bundle, "private") || strings.Contains(bundle, "other") {
		t.Fatal(bundle)
	}
	var trace report.Trace
	if json.Unmarshal([]byte(raw), &trace) != nil || len(trace.Rows) != 2 || trace.Rows[0].At != 500 || trace.Rows[0].Detail.Decoded != 4 || strings.Contains(raw, "private") {
		t.Fatal(raw)
	}
	if strings.Contains(get("/api/report?from=5000&to=6000&room=private-room", "admin", 200), "networkTrace") {
		t.Fatal("high frequency data leaked into regular report")
	}
}
