package main

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"sync"
	"time"
)

// Also compiled in LiveKit's telemetry package via the temporary build overlay.
// One private directory per SFU process. Never persist the HTTP grant or URL.
const (
	observerSpoolFiles = 4096
	observerSpoolBytes = 64 << 20
	observerBatchLimit = 2 << 20
)

// A crash after writing the temporary file but before renaming it may
// leave a complete batch. The drain validates it just like a committed one.
var observerBatchName = regexp.MustCompile(`^obs-[0-9]{19}-[a-f0-9]{16}\.json(\.part)?$`)

type observerBatchFile struct {
	name    string
	bytes   int64
	created time.Time
}

type observerDiskQueue struct {
	dir     string
	writer  sync.Mutex
	mu      sync.Mutex
	pending []observerBatchFile
	bytes   int64
	ready   chan struct{}
}

func openObserverQueue(dir string) (*observerDiskQueue, error) {
	if !filepath.IsAbs(dir) {
		return nil, errors.New("observer spool must be an absolute path")
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	info, err := os.Lstat(dir)
	if err != nil || !info.IsDir() || runtime.GOOS != "windows" && info.Mode().Perm()&0077 != 0 {
		return nil, errors.New("observer spool requires a private directory")
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	q := &observerDiskQueue{dir: dir, ready: make(chan struct{}, 1)}
	for _, entry := range entries {
		if !observerBatchName.MatchString(entry.Name()) || !entry.Type().IsRegular() {
			continue
		}
		f, err := entry.Info()
		if err != nil {
			return nil, err
		}
		if f.Size() > observerBatchLimit {
			return nil, errors.New("unexpected observer file size")
		}
		q.pending = append(q.pending, observerBatchFile{entry.Name(), f.Size(), f.ModTime()})
		q.bytes += f.Size()
	}
	return q, nil
}

func (q *observerDiskQueue) stats() (int, int64) {
	q.mu.Lock()
	defer q.mu.Unlock()
	return len(q.pending), q.bytes
}

func (q *observerDiskQueue) age(now time.Time) float64 {
	q.mu.Lock()
	defer q.mu.Unlock()
	if len(q.pending) == 0 {
		return 0
	}
	return max(0, now.Sub(q.pending[0].created).Seconds())
}

func (q *observerDiskQueue) put(data []byte) error {
	q.writer.Lock()
	defer q.writer.Unlock()
	count, size := q.stats()
	if len(data) == 0 || len(data) > observerBatchLimit || count >= observerSpoolFiles || size+int64(len(data)) > observerSpoolBytes {
		return errors.New("observer spool limit reached")
	}
	var nonce [8]byte
	rand.Read(nonce[:])
	created := time.Now()
	name := fmt.Sprintf("obs-%019d-%x.json", created.UnixNano(), nonce[:])
	path := filepath.Join(q.dir, name)
	tmp := path + ".part"
	f, err := os.OpenFile(tmp, os.O_CREATE|os.O_WRONLY|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	defer os.Remove(tmp)
	if _, err = f.Write(data); err == nil {
		err = f.Sync()
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return err
	}
	if err = os.Rename(tmp, path); err != nil {
		return err
	}
	if runtime.GOOS != "windows" {
		if dir, e := os.Open(q.dir); e == nil {
			_ = dir.Sync()
			_ = dir.Close()
		}
	}
	q.mu.Lock()
	q.pending = append(q.pending, observerBatchFile{name, int64(len(data)), created})
	q.bytes += int64(len(data))
	q.mu.Unlock()
	select {
	case q.ready <- struct{}{}:
	default:
	}
	return nil
}

// Only the single drain worker calls this method. File and HTTP I/O do not
// hold the writer lock. 204 is the collector's explicit commit acknowledgment.
func (q *observerDiskQueue) deliver(ctx context.Context, send func(context.Context, []byte) int) (bool, int, int) {
	q.mu.Lock()
	if len(q.pending) == 0 {
		q.mu.Unlock()
		return false, 0, 0
	}
	head := q.pending[0]
	q.mu.Unlock()
	path := filepath.Join(q.dir, head.name)
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || info.Size() != head.bytes {
		return false, 0, 0
	}
	f, err := os.Open(path)
	if err != nil {
		return false, 0, 0
	}
	actual, err := f.Stat()
	if err != nil || !os.SameFile(info, actual) {
		_ = f.Close()
		return false, 0, 0
	}
	data, err := io.ReadAll(io.LimitReader(f, observerBatchLimit+1))
	_ = f.Close()
	if err != nil || int64(len(data)) != head.bytes {
		return false, 0, 0
	}
	var rows []struct{ ID, Room, Origin string }
	status := 400
	valid := json.Unmarshal(data, &rows) == nil && len(rows) > 0 && len(rows) <= 500
	for _, row := range rows {
		if row.Origin != "sfu" || row.Room == "" || row.ID == "" {
			valid = false
			break
		}
	}
	if valid {
		status = send(ctx, data)
	}
	if status != 204 && status != 400 && status != 413 {
		return false, status, 0
	}
	remaining, err := os.Lstat(path)
	if err != nil || !os.SameFile(info, remaining) || os.Remove(path) != nil {
		return false, status, 0
	}
	q.mu.Lock()
	q.pending = q.pending[1:]
	q.bytes -= head.bytes
	q.mu.Unlock()
	if status == 204 {
		return true, status, 0
	}
	return true, status, max(1, len(rows))
}

func (q *observerDiskQueue) drain(ctx context.Context, send func(context.Context, []byte) int, signal func(int, int)) {
	delay := time.Second
	for ctx.Err() == nil {
		count, _ := q.stats()
		if count == 0 {
			select {
			case <-ctx.Done():
				return
			case <-q.ready:
			}
			continue
		}
		progressed, status, discarded := q.deliver(ctx, send)
		if discarded != 0 || (!progressed && delay == time.Second) || progressed && delay > time.Second {
			signal(status, discarded)
		}
		if progressed {
			delay = time.Second
			continue
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(delay):
		}
		delay = min(delay*2, 15*time.Second)
	}
}
