package httpapi

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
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
	cfg.NotificationsFile = t.TempDir() + "/notifications.json"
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
	call("/api/notifications", "", nil, 401)
	call("/api/notifications", "server-key", nil, 401)
	call("/api/notifications", "console-key", nil, 200)
	var initial struct{ From, To int64 }
	if err := json.Unmarshal(call("/api/report", "console-key", nil, 200).Body.Bytes(), &initial); err != nil || initial.To-initial.From != time.Hour.Milliseconds() {
		t.Fatal(err, initial)
	}
	s := scope{Room: "RM", Peer: "PA", JoinID: "J"}
	call("/api/token", "", s, 401)
	var token struct{ Token string }
	json.Unmarshal(call("/api/token", cfg.IngestKey, s, 200).Body.Bytes(), &token)
	rows := []telemetry.Row{{ID: "1", At: time.Now().UnixMilli(), Room: "RM", Peer: "PA", JoinID: "J", Kind: "connected", Origin: "client"}}
	rows[0].Name = "invalid-room-override"
	rows[0].PeerName = "Test name"
	ack := call("/api/ingest", token.Token, rows, 204).Header()
	received, err1 := strconv.ParseInt(ack.Get("X-Observer-Received"), 10, 64)
	sent, err2 := strconv.ParseInt(ack.Get("X-Observer-Time"), 10, 64)
	if err1 != nil || err2 != nil || received < rows[0].At || sent < received {
		t.Fatal("collector timestamps missing or unordered")
	}
	var participants struct {
		Rooms     []struct{ Name string }
		PeerNames map[string]string
	}
	if err := json.Unmarshal(call("/api/report?room=RM", "console-key", nil, 200).Body.Bytes(), &participants); err != nil || len(participants.Rooms) != 1 || participants.Rooms[0].Name != "" || participants.PeerNames["PA"] != "Test name" {
		t.Fatal(err, participants)
	}
	rows[0].Peer = "another"
	call("/api/ingest", token.Token, rows, 403)
	rows[0].Peer = "PA"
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
