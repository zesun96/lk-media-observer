// Build LiveKit with observation hooks using a temporary Go overlay.
package main

import (
	"bytes"
	_ "embed"
	"encoding/json"
	"flag"
	"log"
	"os"
	"os/exec"
	"path/filepath"
)

//go:embed exporter.gotxt
var exporter []byte

func must(err error) {
	if err != nil {
		log.Fatal(err)
	}
}
func main() {
	src := flag.String("src", "../others/livekit-server", "LiveKit server source tree")
	out := flag.String("out", "bin/livekit-observed.exe", "new executable")
	flag.Parse()
	root, err := filepath.Abs(*src)
	must(err)
	dst, err := filepath.Abs(*out)
	must(err)
	must(os.MkdirAll(filepath.Dir(dst), 0755))
	tmp, err := os.MkdirTemp("", "lk-overlay-")
	must(err)
	defer os.RemoveAll(tmp)
	files := map[string]string{}
	add := func(name string, data []byte) {
		dest := filepath.Join(tmp, name)
		must(os.WriteFile(dest, data, 0600))
		files[filepath.Join(root, "pkg", "telemetry", name)] = dest
	}
	patch := func(name, needle, code string) {
		data, err := os.ReadFile(filepath.Join(root, "pkg", "telemetry", name))
		must(err)
		if bytes.Count(data, []byte(needle)) != 1 {
			log.Fatalf("unsupported LiveKit version: %s", name)
		}
		add(name, bytes.Replace(data, []byte(needle), []byte(code+needle), 1))
	}
	patch("stats.go", "direction := prometheus.Incoming", "observeStats(t.AnalyticsService,roomID,_roomName,key,stat)\n\t\t")
	patch("analyticsservice.go", "if a.events == nil {", "observeEvent(a.nodeID,event)\n\t")
	add("lk_observer.go", exporter)
	spec, err := json.Marshal(map[string]any{"Replace": files})
	must(err)
	path := filepath.Join(tmp, "overlay.json")
	must(os.WriteFile(path, spec, 0600))
	build := exec.Command("go", "build", "-overlay", path, "-o", dst, "./cmd/server")
	build.Dir = root
	build.Stdout = os.Stdout
	build.Stderr = os.Stderr
	if err := build.Run(); err != nil {
		log.Print(err)
		os.RemoveAll(tmp)
		os.Exit(1)
	}
}
