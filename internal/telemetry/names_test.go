package telemetry

import (
	"strings"
	"testing"
	"time"
)

func TestOptionalPeerName(t *testing.T) {
	rows := []Row{
		{Peer: "PA", Kind: "participant_joined", PeerName: "  A\u202e\nlice 👟  "},
		{Peer: "PA2", Kind: "connected", PeerName: strings.Repeat("界", 128)},
		{Peer: "PA3", Kind: "sample", Dir: "down", Track: "T", PeerName: "unnecessary"},
		{Kind: "room_created", PeerName: "not a participant"},
	}
	for i := range rows {
		rows[i].Room = "test"
		rows[i].Name = "Room name"
		rows[i].Origin = "sfu"
	}
	if i := Prepare(rows, time.Now()); i != -1 {
		t.Fatal(i)
	}
	for i, want := range []string{"Alice 👟", strings.Repeat("界", 96), "", ""} {
		if rows[i].PeerName != want || rows[i].Name != "Room name" {
			t.Fatal(i, rows[i])
		}
	}
}
