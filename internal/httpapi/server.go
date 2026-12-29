package httpapi

import (
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httputil"
	"sync"
	"sync/atomic"
	"time"

	"lk-media-observer/internal/config"
	"lk-media-observer/internal/notifications"
	"lk-media-observer/internal/store"
)

type server struct {
	cfg                                  config.Config
	db                                   store.Store
	accepted, rejected, failures, alerts atomic.Uint64
	pendingRows                          atomic.Int64
	busy                                 chan struct{}
	preview                              sync.Mutex
	example                              store.Store
	previewAt                            time.Time
}

// New builds the HTTP routes for one observer instance.
func New(cfg config.Config, db store.Store) http.Handler {
	a := &server{cfg: cfg, db: db, busy: make(chan struct{}, 3)}
	return a.handler()
}

func respond(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(v)
}

func read(w http.ResponseWriter, r *http.Request, dst any) bool {
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2<<20))
	d.DisallowUnknownFields()
	if d.Decode(dst) != nil || d.Decode(&struct{}{}) != io.EOF {
		http.Error(w, "invalid payload", 400)
		return false
	}
	return true
}

func (a *server) trustedRequest(r *http.Request) bool {
	ip, _, _ := net.SplitHostPort(r.RemoteAddr)
	return a.cfg.TrustedIP != "" && ip == a.cfg.TrustedIP && r.Host == a.cfg.Addr
}

func (a *server) handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		respond(w, map[string]bool{"demo": a.cfg.Demo, "auth": a.cfg.AdminKey != "" && !a.trustedRequest(r), "grafana": a.trustedRequest(r) && a.cfg.Grafana != nil, "lab": a.trustedRequest(r) && a.cfg.Lab != nil, "notifications": a.cfg.NotificationsFile != "" && !a.cfg.Demo})
	})
	if a.cfg.NotificationsFile != "" && !a.cfg.Demo {
		mux.HandleFunc("GET /api/notifications", func(w http.ResponseWriter, r *http.Request) {
			if a.cfg.AdminKey != "" && !equal(a.cfg.AdminKey, bearer(r)) && !a.trustedRequest(r) {
				http.Error(w, "unauthorized", http.StatusUnauthorized)
				return
			}
			items, err := notifications.Read(a.cfg.NotificationsFile)
			if err != nil {
				http.Error(w, "notification history unavailable", http.StatusServiceUnavailable)
				return
			}
			respond(w, items)
		})
	}
	mux.HandleFunc("GET /metrics", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain; version=0.0.4")
		fmt.Fprintf(w, "observer_rows_total %d\nobserver_rejected_total %d\nobserver_storage_errors_total %d\nobserver_warning_samples_total %d\n", a.accepted.Load(), a.rejected.Load(), a.failures.Load(), a.alerts.Load())
		fmt.Fprintf(w, "observer_pending_rows %d\n", a.pendingRows.Load())
	})
	mux.HandleFunc("GET /api/report", a.report)
	mux.HandleFunc("GET /api/replay", a.report)
	if a.cfg.Lab != nil && a.cfg.TrustedIP != "" {
		proxy := http.StripPrefix("/lab", httputil.NewSingleHostReverseProxy(a.cfg.Lab))
		mux.HandleFunc("/lab/", func(w http.ResponseWriter, r *http.Request) {
			if !a.trustedRequest(r) {
				http.NotFound(w, r)
				return
			}
			r.Header.Del("Authorization")
			r.Header.Del("Cookie")
			proxy.ServeHTTP(w, r)
		})
	}
	if a.cfg.Grafana != nil && a.cfg.TrustedIP != "" {
		proxy := httputil.NewSingleHostReverseProxy(a.cfg.Grafana)
		mux.HandleFunc("/grafana/", func(w http.ResponseWriter, r *http.Request) {
			if !a.trustedRequest(r) {
				http.NotFound(w, r)
				return
			}
			proxy.ServeHTTP(w, r)
		})
	}
	if !a.cfg.Demo {
		mux.HandleFunc("POST /api/ingest", a.ingestion)
		mux.HandleFunc("POST /api/token", a.mint)
		mux.HandleFunc("POST /api/webhook", a.webhook)
	}
	mux.Handle("/", http.FileServer(http.Dir(a.cfg.WebDir)))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if a.cfg.TrustedIP != "" {
			ip, _, _ := net.SplitHostPort(r.RemoteAddr)
			if !net.ParseIP(ip).IsLoopback() && !a.trustedRequest(r) {
				http.Error(w, "forbidden", 403)
				return
			}
		}
		w.Header().Set("X-Frame-Options", "DENY")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Cache-Control", "no-store")
		if r.URL.Path == "/api/ingest" && a.cfg.Origin != "" && r.Header.Get("Origin") == a.cfg.Origin {
			w.Header().Set("Access-Control-Allow-Origin", a.cfg.Origin)
			w.Header().Set("Access-Control-Allow-Headers", "Authorization, Content-Type")
			w.Header().Set("Access-Control-Expose-Headers", "X-Observer-Time, X-Observer-Received")
			w.Header().Set("Access-Control-Allow-Methods", "POST")
			if r.Method == "OPTIONS" {
				w.WriteHeader(204)
				return
			}
		}
		mux.ServeHTTP(w, r)
	})
}
