package config

import (
	"strings"
	"testing"
)

func TestLoad(t *testing.T) {
	for _, key := range []string{"OBSERVER_ADMIN_KEY", "OBSERVER_INGEST_KEY", "OBSERVER_TRUSTED_IP", "OBSERVER_LOOPBACK", "OBSERVER_GRAFANA", "OBSERVER_WEB", "OBSERVER_FILE"} {
		t.Setenv(key, "")
	}
	t.Setenv("OBSERVER_ADDR", "0.0.0.0:8790")
	if _, err := Load([]string{"-demo"}); err == nil {
		t.Fatal("accepted public listener without admin key")
	}
	cfg, err := Load([]string{"-addr", "127.0.0.1:9000", "-demo"})
	if err != nil || !cfg.Demo || cfg.Addr != "127.0.0.1:9000" || cfg.WebDir != "dist" || cfg.JournalFile != "data/records.jsonl" {
		t.Fatal("unexpected flag or file defaults", err)
	}
	t.Setenv("OBSERVER_ADMIN_KEY", strings.Repeat("a", 24))
	t.Setenv("OBSERVER_INGEST_KEY", strings.Repeat("a", 24))
	if _, err := Load(nil); err == nil {
		t.Fatal("accepted identical keys")
	}
	t.Setenv("OBSERVER_INGEST_KEY", strings.Repeat("b", 24))
	t.Setenv("OBSERVER_TRUSTED_IP", "192.0.2.1")
	t.Setenv("OBSERVER_GRAFANA", "http://192.0.2.2:3000")
	if _, err := Load(nil); err == nil {
		t.Fatal("accepted remote Grafana")
	}
	t.Setenv("OBSERVER_GRAFANA", "http://127.0.0.1:13000")
	t.Setenv("OBSERVER_LOOPBACK", "0.0.0.0:18790")
	if _, err := Load(nil); err == nil {
		t.Fatal("accepted external loopback listener")
	}
	t.Setenv("OBSERVER_LOOPBACK", "127.0.0.1:18790")
	if cfg, err := Load(nil); err != nil || cfg.Grafana == nil || cfg.Demo {
		t.Fatal("valid listener configuration rejected", err)
	}
}
