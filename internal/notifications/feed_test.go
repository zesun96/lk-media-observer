package notifications

import (
	"bytes"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestDelivery(t *testing.T) {
	f := &Feed{Path: filepath.Join(t.TempDir(), "notifications.json")}
	body := `{"alerts":[{"status":"firing","labels":{"alertname":"LiveKitSFUDown","severity":"critical","instance":"B · Windows","secret":"never-store"},"annotations":{"body":"never-store"},"startsAt":"2026-12-29T00:00:00Z","fingerprint":"abcd"}]}`
	send := func(s string, origin string) int {
		w := httptest.NewRecorder()
		req := httptest.NewRequest("POST", "http://127.0.0.1:19094/alerts", strings.NewReader(s))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", origin)
		f.ServeHTTP(w, req)
		return w.Code
	}
	if send(body, "https://example.com") != 404 || send(body+"{}", "") != 400 || send("{}", "") != 400 {
		t.Fatal("invalid input accepted")
	}
	for _, s := range []string{body, body, strings.ReplaceAll(body, "firing", "resolved"), body} {
		if send(s, "") != 204 {
			t.Fatal("delivery failed")
		}
	}
	events, err := Read(f.Path)
	if err != nil || len(events) != 2 || events[0].State != "resolved" || events[1].Target != "B · Windows" {
		t.Fatalf("%+v %v", events, err)
	}
	b, _ := os.ReadFile(f.Path)
	if bytes.Contains(b, []byte("never-store")) {
		t.Fatal("forwarded extra fields")
	}
	if err := os.WriteFile(f.Path, []byte("broken"), 0600); err != nil {
		t.Fatal(err)
	}
	if send(body, "") != 503 {
		t.Fatal("failed write must be retried")
	}
}

func TestBound(t *testing.T) {
	f := &Feed{Path: filepath.Join(t.TempDir(), "events.json")}
	batch := make([]Event, Limit)
	for i := range batch {
		batch[i].Key = string(rune(100 + i))
	}
	if err := f.save(batch); err != nil {
		t.Fatal(err)
	}
	if err := f.save([]Event{{Key: "new"}}); err != nil {
		t.Fatal(err)
	}
	got, err := Read(f.Path)
	if err != nil || len(got) != Limit || got[0].Key != "new" {
		t.Fatal(err, len(got))
	}
}
