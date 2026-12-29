package config

import (
	"errors"
	"flag"
	"net"
	"net/url"
	"os"
)

// Config holds startup settings for the observer command.
type Config struct {
	Addr, Loopback, TrustedIP                         string
	AdminKey, IngestKey, Origin                       string
	WebDir                                            string
	Grafana                                           *url.URL
	Lab                                               *url.URL
	LiveKitKey, LiveKitSecret                         string
	Demo, ParticipantNames                            bool
	JournalFile                                       string
	NotificationsFile                                 string
	ClickHouseURL, ClickHouseUser, ClickHousePassword string
}

func env(k, fallback string) string {
	if s := os.Getenv(k); s != "" {
		return s
	}
	return fallback
}

// Load applies command line overrides to environment settings and validates the listeners.
func Load(args []string) (Config, error) {
	cfg := Config{
		ParticipantNames:   os.Getenv("OBSERVER_PARTICIPANT_NAMES") == "1",
		Loopback:           os.Getenv("OBSERVER_LOOPBACK"),
		TrustedIP:          os.Getenv("OBSERVER_TRUSTED_IP"),
		AdminKey:           os.Getenv("OBSERVER_ADMIN_KEY"),
		IngestKey:          os.Getenv("OBSERVER_INGEST_KEY"),
		Origin:             os.Getenv("OBSERVER_ORIGIN"),
		WebDir:             env("OBSERVER_WEB", "dist"),
		LiveKitKey:         os.Getenv("LIVEKIT_API_KEY"),
		LiveKitSecret:      os.Getenv("LIVEKIT_API_SECRET"),
		JournalFile:        env("OBSERVER_FILE", "data/records.jsonl"),
		NotificationsFile:  os.Getenv("OBSERVER_NOTIFICATIONS_FILE"),
		ClickHouseURL:      os.Getenv("CLICKHOUSE_URL"),
		ClickHouseUser:     env("CLICKHOUSE_USER", "default"),
		ClickHousePassword: os.Getenv("CLICKHOUSE_PASSWORD"),
	}
	flags := flag.NewFlagSet("observer", flag.ContinueOnError)
	flags.StringVar(&cfg.Addr, "addr", env("OBSERVER_ADDR", "127.0.0.1:8790"), "HTTP listen address")
	flags.BoolVar(&cfg.Demo, "demo", false, "isolated read-only fixtures")
	if err := flags.Parse(args); err != nil {
		return Config{}, err
	}
	host, _, _ := net.SplitHostPort(cfg.Addr)
	if !net.ParseIP(host).IsLoopback() && len(cfg.AdminKey) < 24 {
		return Config{}, errors.New("set OBSERVER_ADMIN_KEY (>=24 characters) for non-loopback")
	}
	if !cfg.Demo && (len(cfg.IngestKey) < 24 || cfg.AdminKey == cfg.IngestKey) {
		return Config{}, errors.New("set unique OBSERVER_INGEST_KEY (>=24 characters)")
	}
	if cfg.Loopback != "" {
		h, _, err := net.SplitHostPort(cfg.Loopback)
		if err != nil || !net.ParseIP(h).IsLoopback() {
			return Config{}, errors.New("expected loopback address")
		}
	}
	if target := os.Getenv("OBSERVER_GRAFANA"); target != "" && cfg.TrustedIP != "" {
		u, err := url.Parse(target)
		if err != nil || !net.ParseIP(u.Hostname()).IsLoopback() {
			return Config{}, errors.New("Grafana must be local")
		}
		cfg.Grafana = u
	}
	if target := os.Getenv("OBSERVER_LAB"); target != "" && cfg.TrustedIP != "" {
		u, err := url.Parse(target)
		if err != nil || u.Scheme != "http" || !net.ParseIP(u.Hostname()).IsLoopback() || u.User != nil || u.Path != "" {
			return Config{}, errors.New("expected local lab HTTP origin")
		}
		cfg.Lab = u
	}
	return cfg, nil
}
