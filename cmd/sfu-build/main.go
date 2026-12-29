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

//go:embed spool.go
var spool []byte

func must(err error) {
	if err != nil {
		log.Fatal(err)
	}
}
func main() {
	src := flag.String("src", "../others/livekit-server", "LiveKit server source tree")
	out := flag.String("out", "bin/livekit-observed.exe", "new executable")
	restrictTCP := flag.Bool("private-ice-tcp", false, "bind ICE/TCP to the private IPv4 node address in a QA deployment")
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
	add("lk_observer_queue.go", bytes.Replace(spool, []byte("package main"), []byte("package telemetry"), 1))
	var modfile string
	if *restrictTCP {
		find := exec.Command("go", "list", "-m", "-f", "{{.Dir}}", "github.com/livekit/mediatransportutil")
		find.Dir = root
		mod, err := find.Output()
		must(err)
		// Go forbids overlays under the module cache. Point a temporary
		// modfile at a private build copy and leave the shared cache intact.
		local := filepath.Join(tmp, "mediatransportutil")
		must(os.CopyFS(local, os.DirFS(string(bytes.TrimSpace(mod)))))
		for _, name := range []string{"go.mod", "go.sum"} {
			body, err := os.ReadFile(filepath.Join(root, name))
			must(err)
			must(os.WriteFile(filepath.Join(tmp, name), body, 0600))
		}
		modfile = filepath.Join(tmp, "go.mod")
		edit := exec.Command("go", "mod", "edit", "-modfile="+modfile, "-replace=github.com/livekit/mediatransportutil="+filepath.ToSlash(local))
		edit.Dir = root
		edit.Stderr = os.Stderr
		must(edit.Run())
		file := filepath.Join(local, "pkg", "rtcconfig", "webrtc_config.go")
		data, err := os.ReadFile(file)
		must(err)
		needle := []byte(`tcpListener, err = net.ListenTCP("tcp", &net.TCPAddr{`)
		if bytes.Count(data, needle) != 1 {
			log.Fatal("unsupported ICE/TCP implementation")
		}
		replacement := []byte(`qaNodeIP := net.ParseIP(rtcConf.NodeIP.PrimaryIP()).To4()
		if qaNodeIP == nil || (!qaNodeIP.IsPrivate() && !qaNodeIP.IsLoopback()) {
			return nil, errors.New("QA ICE/TCP requires a private IPv4 node_ip")
		}
		// A userspace VPN maps one virtual candidate to a loopback-only mux.
		if rtcConf.EnableLoopbackCandidate && len(rtcConf.IPs.Includes) == 1 && rtcConf.IPs.Includes[0] == "127.0.0.1/32" {
			qaNodeIP = net.IPv4(127, 0, 0, 1)
		}
		tcpListener, err = net.ListenTCP("tcp4", &net.TCPAddr{
			IP: qaNodeIP,`)
		must(os.WriteFile(file, bytes.Replace(data, needle, replacement, 1), 0600))
	}
	spec, err := json.Marshal(map[string]any{"Replace": files})
	must(err)
	path := filepath.Join(tmp, "overlay.json")
	must(os.WriteFile(path, spec, 0600))
	args := []string{"build", "-overlay", path, "-o", dst}
	if modfile != "" {
		args = append(args, "-modfile="+modfile, "-trimpath", "-ldflags=-s -w")
	}
	build := exec.Command("go", append(args, "./cmd/server")...)
	build.Dir = root
	build.Stdout = os.Stdout
	build.Stderr = os.Stderr
	if err := build.Run(); err != nil {
		log.Print(err)
		os.RemoveAll(tmp)
		os.Exit(1)
	}
}
