// Command alertlog receives local Alertmanager notifications on loopback only.
package main

import (
	"log"
	"net/http"
	"time"

	"lk-media-observer/internal/notifications"
)

func main() {
	s := &http.Server{Addr: "127.0.0.1:19094", Handler: &notifications.Feed{Path: "state/notifications.json"}, ReadTimeout: 5 * time.Second, WriteTimeout: 10 * time.Second, IdleTimeout: 30 * time.Second, MaxHeaderBytes: 8192}
	log.Fatal(s.ListenAndServe())
}
