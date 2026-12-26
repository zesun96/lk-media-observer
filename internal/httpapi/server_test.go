package httpapi

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
	"time"

	"lk-media-observer/internal/config"
	"lk-media-observer/internal/store"
	"lk-media-observer/internal/telemetry"
)

func TestAccessAndTokens(t *testing.T) {
	db, _ := store.OpenJournal("")
	grafana, _ := url.Parse("http://127.0.0.1:13000")
	cfg := config.Config{IngestKey: "server-key", AdminKey: "console-key", LiveKitKey: "observer", LiveKitSecret: telemetry.NewID(), TrustedIP: "192.168.3.126", Addr: "192.168.3.147:8790", Grafana: grafana, WebDir: t.TempDir()}
	h := New(cfg, db)
	call := func(path, key string, v any, expected int) *httptest.ResponseRecorder {
		b, _ := json.Marshal(v)
		method := "POST"
		if v == nil {
			method = "GET"
		}
		r := httptest.NewRequest(method, path, bytes.NewReader(b))
		r.RemoteAddr = "127.0.0.1:555"
		r.Header.Set("Authorization", "Bearer "+key)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != expected {
			t.Fatalf("%s: got %d want %d: %s", path, w.Code, expected, w.Body)
		}
		return w
	}
	call("/api/webhook", "bad", map[string]string{}, 401)
	call("/api/report", "", nil, 401)
	call("/api/report", "console-key", nil, 200)
	s := scope{"RM", "PA", "J", 0}
	call("/api/token", "", s, 401)
	var token struct{ Token string }
	json.Unmarshal(call("/api/token", cfg.IngestKey, s, 200).Body.Bytes(), &token)
	rows := []telemetry.Row{{ID: "1", At: time.Now().UnixMilli(), Room: "RM", Peer: "PA", JoinID: "J", Kind: "connected", Origin: "client"}}
	call("/api/ingest", token.Token, rows, 204)
	rows[0].Origin = "sfu"
	call("/api/ingest", token.Token, rows, 403)
	rows[0].Origin = "client"
	rows[0].Room = "other"
	call("/api/ingest", token.Token, rows, 403)
	rows[0].Bytes = -50
	call("/api/ingest", cfg.IngestKey, rows, 400)
	for ip, code := range map[string]int{"192.168.3.126": 200, "192.168.3.101": 403} {
		req := httptest.NewRequest(http.MethodGet, "http://"+cfg.Addr+"/api/report", nil)
		req.RemoteAddr = ip + ":1234"
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != code {
			t.Fatal(ip, rec.Code)
		}
	}
}
