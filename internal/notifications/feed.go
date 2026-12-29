// Package notifications retains a bounded, local incident history. The listener
// is separate from the collector so ObserverDown can be recorded during outages.
package notifications

import (
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"time"
	"unicode"
)

const Limit = 256

type Event struct {
	Name     string    `json:"name"`
	Target   string    `json:"target"`
	Severity string    `json:"severity"`
	State    string    `json:"state"`
	At       time.Time `json:"at"`
	Start    time.Time `json:"start"`
	Key      string    `json:"key"`
}

type Feed struct {
	Path string
	mu   sync.Mutex
}

func Read(path string) ([]Event, error) {
	file, err := os.Open(path)
	if errors.Is(err, os.ErrNotExist) {
		return []Event{}, nil
	}
	if err != nil {
		return nil, err
	}
	defer file.Close()
	var events []Event
	if err := json.NewDecoder(io.LimitReader(file, 1<<20)).Decode(&events); err != nil {
		return nil, err
	}
	return events, nil
}

func (f *Feed) save(batch []Event) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	events, err := Read(f.Path)
	if err != nil {
		return err
	}
	changed := false
	for _, e := range batch {
		duplicate := false
		for _, existing := range events {
			if existing.Key == e.Key && existing.Start.Equal(e.Start) {
				// Ignore repeated reminders and late firing retries after recovery.
				duplicate = existing.State == e.State || existing.State == "resolved"
				break
			}
		}
		if !duplicate {
			events = append([]Event{e}, events...)
			changed = true
		}
	}
	if !changed {
		return nil
	}
	events = events[:min(len(events), Limit)]
	tmp, err := os.CreateTemp(filepath.Dir(f.Path), ".alerts-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if err = json.NewEncoder(tmp).Encode(events); err == nil {
		err = tmp.Sync()
	}
	if closeErr := tmp.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	return os.Rename(tmp.Name(), f.Path)
}

func label(s string) bool {
	if len(s) > 120 {
		return false
	}
	for _, r := range s {
		if unicode.IsControl(r) {
			return false
		}
	}
	return true
}

func (f *Feed) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	ct, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if r.Method != "POST" || r.URL.Path != "/alerts" || r.Host != "127.0.0.1:19094" || r.Header.Get("Origin") != "" || ct != "application/json" {
		http.NotFound(w, r)
		return
	}
	var payload struct {
		Alerts []struct {
			Status, Fingerprint string
			StartsAt, EndsAt    time.Time
			Labels              map[string]string
		}
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
	if dec.Decode(&payload) != nil || dec.Decode(new(any)) != io.EOF || len(payload.Alerts) < 1 || len(payload.Alerts) > Limit {
		http.Error(w, "invalid notification", 400)
		return
	}
	batch := make([]Event, 0, len(payload.Alerts))
	for _, a := range payload.Alerts {
		e := Event{Name: a.Labels["alertname"], Target: a.Labels["instance"], Severity: a.Labels["severity"], State: a.Status, Start: a.StartsAt, At: time.Now().UTC(), Key: a.Fingerprint}
		if e.Target == "" {
			e.Target = a.Labels["node_id"]
		}
		if e.State == "resolved" && !a.EndsAt.IsZero() {
			e.At = a.EndsAt
		}
		if (e.State != "firing" && e.State != "resolved") || e.Start.IsZero() || e.Name == "" || e.Key == "" || !label(e.Name) || !label(e.Target) || !label(e.Severity) || !label(e.Key) {
			http.Error(w, "invalid alert", 400)
			return
		}
		batch = append(batch, e)
	}
	if err := f.save(batch); err != nil {
		http.Error(w, "storage unavailable", 503)
		return
	}
	w.WriteHeader(204)
}
