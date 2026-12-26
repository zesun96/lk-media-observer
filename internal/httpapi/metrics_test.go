package httpapi

import (
	"context"
	"errors"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"lk-media-observer/internal/config"
	"lk-media-observer/internal/store"
	"lk-media-observer/internal/telemetry"
)

type metricsStore struct {
	store.Store
	write func() error
}

func (s *metricsStore) Insert(context.Context, []telemetry.Row) error { return s.write() }

func TestPendingRows(t *testing.T) {
	db := &metricsStore{}
	app := &server{cfg: config.Config{WebDir: t.TempDir()}, db: db}
	h := app.handler()
	assertMetric := func(line string) {
		t.Helper()
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest("GET", "/metrics", nil))
		if !strings.Contains(w.Body.String(), line+"\n") {
			t.Fatal(w.Body.String())
		}
	}
	assertMetric("observer_pending_rows 0")
	for _, fail := range []bool{false, true} {
		db.write = func() error {
			assertMetric("observer_pending_rows 2")
			if fail {
				return errors.New("test write failure")
			}
			return nil
		}
		now := time.Now().UnixMilli()
		rows := []telemetry.Row{
			{ID: "1", At: now, Room: "RM", Peer: "PA", JoinID: "J", Kind: "connected", Origin: "client"},
			{ID: "2", At: now, Room: "RM", Peer: "PB", JoinID: "K", Kind: "connected", Origin: "client"},
		}
		w := httptest.NewRecorder()
		app.save(w, httptest.NewRequest("POST", "/api/ingest", nil), rows)
		if !fail && w.Code != 204 || fail && w.Code != 503 {
			t.Fatal(w.Code)
		}
		assertMetric("observer_pending_rows 0")
	}
	assertMetric("observer_rows_total 2")
	assertMetric("observer_storage_errors_total 1")
}
