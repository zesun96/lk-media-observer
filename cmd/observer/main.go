package main

import (
	"context"
	"errors"
	"flag"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"lk-media-observer/internal/config"
	"lk-media-observer/internal/demo"
	"lk-media-observer/internal/httpapi"
	"lk-media-observer/internal/store"
)

func main() {
	cfg, err := config.Load(os.Args[1:])
	if errors.Is(err, flag.ErrHelp) {
		return
	}
	if err != nil {
		log.Fatal(err)
	}
	db, err := openStore(cfg)
	if err != nil {
		log.Fatal(err)
	}

	srv := &http.Server{
		Addr:              cfg.Addr,
		Handler:           httpapi.New(cfg, db),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      60 * time.Second,
		IdleTimeout:       60 * time.Second,
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	go func() { <-ctx.Done(); srv.Shutdown(context.Background()) }()
	log.Printf("Observer http://%s demo=%t", cfg.Addr, cfg.Demo)
	if cfg.Loopback != "" {
		ln, err := net.Listen("tcp", cfg.Loopback)
		if err != nil {
			log.Fatal(err)
		}
		go srv.Serve(ln)
	}
	if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatal(err)
	}
}

func openStore(cfg config.Config) (store.Store, error) {
	if cfg.Demo {
		return demo.New(), nil
	}
	if cfg.ClickHouseURL == "" {
		return store.OpenJournal(cfg.JournalFile)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	return store.OpenClickHouse(ctx, cfg.ClickHouseURL, cfg.ClickHouseUser, cfg.ClickHousePassword)
}
