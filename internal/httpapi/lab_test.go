package httpapi

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"lk-media-observer/internal/config"
	"lk-media-observer/internal/store"
)

func TestLabProxyTrustedViewerOnly(t *testing.T) {
	const addr = "192.0.2.25:8790"
	const trusted = "192.0.2.27"
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Host != addr || r.URL.Path != "/api/status" || r.Header.Get("Authorization") != "" || r.Header.Get("Cookie") != "" {
			t.Error("invalid lab proxy scope")
		}
		w.WriteHeader(204)
	}))
	defer upstream.Close()
	u, _ := url.Parse(upstream.URL)
	db, _ := store.OpenJournal("")
	h := New(config.Config{Lab: u, TrustedIP: trusted, Addr: addr, WebDir: t.TempDir()}, db)
	call := func(remote, host, path string, want int) string {
		t.Helper()
		r := httptest.NewRequest("GET", "http://"+host+path, nil)
		r.RemoteAddr = remote + ":5678"
		r.Header.Set("Authorization", "Bearer private")
		r.Header.Set("Cookie", "private=1")
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("%s %s: %d", remote, path, w.Code)
		}
		return w.Body.String()
	}
	if !strings.Contains(call(trusted, addr, "/healthz", 200), "\"lab\":true") {
		t.Fatal("missing lab capability")
	}
	call(trusted, addr, "/lab/api/status", 204)
	call("192.0.2.28", addr, "/lab/api/status", 403)
	call(trusted, "unexpected.invalid", "/lab/api/status", 403)
	call("127.0.0.1", addr, "/lab/api/status", 404)
}
