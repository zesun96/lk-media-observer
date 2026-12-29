package main

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

var samplePayload = []byte(`[{"id":"OB_a","kind":"sample","origin":"sfu","room":"RM_local","peer":"PA_local"}]`)

func openTestQueue(t *testing.T, dir string) *observerDiskQueue {
	t.Helper()
	if err := os.Chmod(dir, 0700); err != nil {
		t.Fatal(err)
	}
	q, err := openObserverQueue(dir)
	if err != nil {
		t.Fatal(err)
	}
	return q
}

func TestResumeUnacknowledged(t *testing.T) {
	dir := t.TempDir()
	q := openTestQueue(t, dir)
	if err := os.WriteFile(filepath.Join(dir, "not-owned.json"), []byte("keep"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := q.put(samplePayload); err != nil {
		t.Fatal(err)
	}
	seen := 0
	for _, code := range []int{0, 401, 403, 429, 500, 200, 204} {
		q = openTestQueue(t, dir)
		if n, b := q.stats(); n != 1 || b != int64(len(samplePayload)) {
			t.Fatal(n, b)
		}
		ok, status, dropped := q.deliver(t.Context(), func(ctx context.Context, data []byte) int {
			seen++
			if !bytes.Equal(data, samplePayload) {
				t.Fatal("payload changed")
			}
			return code
		})
		if ok != (code == 204) || status != code || dropped != 0 {
			t.Fatal(ok, status, dropped)
		}
	}
	if n, b := q.stats(); n != 0 || b != 0 || seen != 7 {
		t.Fatal(n, b, seen)
	}
	if data, err := os.ReadFile(filepath.Join(dir, "not-owned.json")); err != nil || string(data) != "keep" {
		t.Fatal(err)
	}
}

func TestInvalidAndBoundedQueue(t *testing.T) {
	dir := t.TempDir()
	if _, err := openObserverQueue("relative"); err == nil {
		t.Fatal("relative directory")
	}
	q := openTestQueue(t, dir)
	if q.put(nil) == nil || q.put(make([]byte, observerBatchLimit+1)) == nil {
		t.Fatal("invalid payload size accepted")
	}
	q.bytes = observerSpoolBytes
	if q.put(samplePayload) == nil {
		t.Fatal("overflow accepted")
	}
	q.bytes = 0
	for _, body := range [][]byte{[]byte("{bad"), samplePayload, samplePayload} {
		if err := q.put(body); err != nil {
			t.Fatal(err)
		}
	}
	for _, code := range []int{400, 413, 204} {
		ok, status, lost := q.deliver(t.Context(), func(_ context.Context, data []byte) int {
			if !bytes.Equal(data, samplePayload) {
				t.Fatal("malformed data forwarded")
			}
			return code
		})
		if !ok || status != code || ((lost == 0) != (code == 204)) {
			t.Fatal(ok, status, lost)
		}
	}
	if n, b := q.stats(); n != 0 || b != 0 {
		t.Fatal(n, b)
	}
}

func TestRecoverInterruptedWrite(t *testing.T) {
	dir := t.TempDir()
	base := "obs-1700000000000000000-1234567890abcde"
	for suffix, data := range map[string][]byte{
		"0.json.part":  samplePayload,
		"1.json.part":  []byte("[{"),
		"2.json.part":  {},
		"3.other.part": samplePayload,
	} {
		if err := os.WriteFile(filepath.Join(dir, base+suffix), data, 0600); err != nil {
			t.Fatal(err)
		}
	}
	q := openTestQueue(t, dir)
	if n, _ := q.stats(); n != 3 || q.age(time.Now().Add(3*time.Minute)) < 179 || q.age(time.Time{}) != 0 {
		t.Fatal(n, q.age(time.Now()))
	}
	calls := 0
	for i := range 3 {
		ok, code, drops := q.deliver(t.Context(), func(_ context.Context, b []byte) int {
			calls++
			if !bytes.Equal(b, samplePayload) {
				t.Fatal("incomplete write forwarded")
			}
			return 204
		})
		if !ok || (i == 0) != (code == 204 && drops == 0) || (i > 0 && drops < 1) {
			t.Fatal(i, ok, code, drops)
		}
	}
	rest, err := os.ReadDir(dir)
	if err != nil || len(rest) != 1 || rest[0].Name() != base+"3.other.part" || q.age(time.Now()) != 0 || calls != 1 {
		t.Fatal(rest, calls, err)
	}
}

func TestQueueAcceptsBatchesDuringSlowDelivery(t *testing.T) {
	q := openTestQueue(t, t.TempDir())
	if err := q.put(samplePayload); err != nil {
		t.Fatal(err)
	}
	started := make(chan struct{})
	ctx, cancel := context.WithCancel(t.Context())
	var once sync.Once
	done := make(chan struct{})
	go func() {
		defer close(done)
		q.drain(ctx, func(ctx context.Context, _ []byte) int {
			once.Do(func() { close(started) })
			<-ctx.Done()
			return 0
		}, func(int, int) {})
	}()
	defer cancel()
	select {
	case <-started:
	case <-time.After(2 * time.Second):
		t.Fatal("not started")
	}
	if err := q.put(samplePayload); err != nil {
		t.Fatal(err)
	}
	cancel()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("not stopped")
	}
	if n, _ := q.stats(); n != 2 {
		t.Fatal(n)
	}
}
