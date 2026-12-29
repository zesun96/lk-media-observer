package store

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sync"

	"lk-media-observer/internal/telemetry"
)

const localLimit = 120000

type journal struct {
	mu     sync.RWMutex
	path   string
	rows   []telemetry.Row
	seen   map[string]bool
	pos    int
	writes int
}

// OpenJournal opens a rotating file journal, or a memory journal for an empty path.
func OpenJournal(path string) (Store, error) {
	j := &journal{path: path, seen: map[string]bool{}}
	if path == "" {
		return j, nil
	}
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return nil, err
	}
	for _, p := range []string{path + ".prev", path} {
		f, err := os.Open(p)
		if os.IsNotExist(err) {
			continue
		}
		if err != nil {
			return nil, err
		}
		sc := bufio.NewScanner(f)
		for sc.Scan() {
			var e telemetry.Row
			if err = json.Unmarshal(sc.Bytes(), &e); err != nil {
				f.Close()
				return nil, fmt.Errorf("%s: %w", p, err)
			}
			if !j.seen[e.ID] {
				j.push(e)
			}
			if p == path {
				j.writes++
			}
		}
		f.Close()
		if err = sc.Err(); err != nil {
			return nil, err
		}
	}
	return j, nil
}

func (j *journal) push(e telemetry.Row) {
	if len(j.rows) < localLimit {
		j.rows = append(j.rows, e)
	} else {
		delete(j.seen, j.rows[j.pos].ID)
		j.rows[j.pos] = e
		j.pos = (j.pos + 1) % localLimit
	}
	j.seen[e.ID] = true
}

func (j *journal) Insert(_ context.Context, rows []telemetry.Row) error {
	j.mu.Lock()
	defer j.mu.Unlock()
	var b bytes.Buffer
	for _, e := range rows {
		if !j.seen[e.ID] {
			if err := json.NewEncoder(&b).Encode(e); err != nil {
				return err
			}
		}
	}
	if b.Len() == 0 {
		return nil
	}
	if j.path != "" {
		if j.writes >= localLimit {
			if err := os.Rename(j.path, j.path+".prev"); err != nil {
				return err
			}
			j.writes = 0
		}
		f, err := os.OpenFile(j.path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600)
		if err != nil {
			return err
		}
		_, err = f.Write(b.Bytes())
		closeErr := f.Close()
		if err != nil {
			return err
		}
		if closeErr != nil {
			return closeErr
		}
	}
	for _, e := range rows {
		if !j.seen[e.ID] {
			j.push(e)
			j.writes++
		}
	}
	return nil
}

func (j *journal) Scan(ctx context.Context, q Query, fn func(Record)) (bool, error) {
	j.mu.RLock()
	defer j.mu.RUnlock()
	joins := map[string]bool{}
	if q.Replay {
		for _, e := range j.rows {
			if e.At >= q.From && e.At < q.To && e.Room == q.Room && e.Peer == q.Focus && e.Origin == "client" && e.JoinID != "" {
				joins[e.JoinID] = true
			}
		}
	}
	for _, e := range j.rows {
		if q.Attempts != (e.Room == "") {
			continue
		}
		if q.Replay && e.Peer != q.Focus && !(e.Origin == "client" && joins[e.JoinID]) {
			continue
		}
		if !q.Replay && (e.Kind == "networkTrace" || e.Kind == "clockSync") {
			continue
		}
		if q.Room != "" && e.Room == q.Room && !q.Replay && e.At < q.From && (e.PeerName != "" ||
			e.Track != "" && (e.Kind == "track_published" || e.Kind == "sample" && e.Dir == "up" || e.Kind != "sample" && e.Publisher != "")) {
			fn(Record{Row: e, ContextOnly: true})
		}
		if e.At >= q.From && e.At < q.To && (q.Room == "" || q.Room == e.Room) {
			fn(Record{Row: e})
		}
	}
	return len(j.rows) == localLimit && q.From <= j.rows[j.pos].At, ctx.Err()
}
