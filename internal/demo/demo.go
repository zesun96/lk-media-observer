package demo

import (
	"context"
	"fmt"
	"math"
	"time"

	"lk-media-observer/internal/store"
	"lk-media-observer/internal/telemetry"
)

// New creates an isolated in-memory set of sample meetings.
func New() store.Store {
	db, _ := store.OpenJournal("")
	end := time.Now().UnixMilli() / 5000 * 5000
	for n := 0; n < 3; n++ {
		rooms := []string{"产品全员会议", "研发周会", "移动端音视频测试"}
		room := fmt.Sprintf("RM_DEMO%d", n+1)
		var rows []telemetry.Row
		add := func(e telemetry.Row) {
			e.ID = telemetry.NewID()
			e.Room = room
			e.Name = rooms[n]
			e.Node = fmt.Sprintf("sfu-sh-%02d", n+1)
			if e.Origin == "" {
				e.Origin = "sfu"
			}
			rows = append(rows, e)
		}
		for i := 0; i < []int{300, 42, 8}[n]; i++ {
			peer := fmt.Sprintf("PA_%04d", i)
			add(telemetry.Row{At: end - 600000, Peer: peer, PeerName: fmt.Sprintf("参会者 %03d", i+1), Kind: "participant_joined"})
			for t := 0; t < 120; t++ {
				at := end - int64(119-t)*5000
				bytes := int64(280000 + 38000*math.Sin(float64(t)/7) + float64(i%9)*8000)
				if t >= 55 && t < 76 {
					bytes *= 2
				}
				source := "camera"
				track := fmt.Sprintf("TR_%02d", i%9)
				pub := fmt.Sprintf("PA_%04d", i%9+1)
				if i%9 == 0 {
					source = "screen_share"
				}
				if i%9 == 1 {
					source = "microphone"
					bytes /= 10
				}
				rtt := float64(30 + i%32)
				if i == 17 && t == 90 {
					rtt = 480
				}
				add(telemetry.Row{At: at, Kind: "sample", Peer: peer, Publisher: pub, Track: track, Dir: "down", Source: source, Bytes: bytes, RTX: bytes / 36, RTT: rtt, Packets: 260, Lost: 2, Jitter: 3, Duration: 5000})
				if i < 9 {
					add(telemetry.Row{At: at, Kind: "sample", Peer: pub, Publisher: pub, Track: track, Dir: "up", Source: source, Bytes: bytes * 2, Duration: 5000})
				}
			}
		}
		for k, kind := range []string{"network", "signalReconnecting", "reconnecting", "participant_resumed", "reconnected"} {
			e := telemetry.Row{At: end - 146000 + int64(k*970), Peer: "PA_0017", JoinID: "join-demo", Kind: kind, Origin: "client", Platform: "Android", Version: "2.21.0"}
			if k == 0 {
				e.Reason = "Wi-Fi → 5G"
			}
			if k == 1 || k == 2 {
				e.Reason = "attempt-1"
			}
			if k == 3 {
				e.Origin = "sfu"
				e.Reason = "RR_SIGNAL_DISCONNECTED"
			}
			if k == 4 {
				e.Duration = 2910
			}
			add(e)
		}
		db.Insert(context.Background(), rows)
	}
	return db
}
