package httpapi

import (
	"net/http"
	"strings"

	"github.com/livekit/protocol/auth"
	"github.com/livekit/protocol/webhook"

	"lk-media-observer/internal/telemetry"
)

func (a *server) webhook(w http.ResponseWriter, r *http.Request) {
	key, secret := a.cfg.LiveKitKey, a.cfg.LiveKitSecret
	if key == "" || secret == "" {
		http.NotFound(w, r)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 2<<20)
	ev, err := webhook.ReceiveWebhookEvent(r, auth.NewSimpleKeyProvider(key, secret))
	if err != nil {
		http.Error(w, "invalid webhook", 401)
		return
	}
	room, p, t := ev.GetRoom(), ev.GetParticipant(), ev.GetTrack()
	if room.GetSid() == "" {
		w.WriteHeader(204)
		return
	}
	e := telemetry.Row{ID: "wh-" + ev.GetId(), At: ev.GetCreatedAt() * 1000, Room: room.GetSid(), Name: room.GetName(), Peer: p.GetSid(), Track: t.GetSid(), Kind: ev.GetEvent(), Origin: "webhook"}
	if a.cfg.ParticipantNames {
		e.PeerName = p.GetName()
	}
	if t != nil {
		e.Source = strings.ToLower(t.GetSource().String())
		e.Publisher = e.Peer
	}
	if ev.GetEvent() == "participant_left" {
		e.Reason = p.GetDisconnectReason().String()
	}
	a.save(w, r, []telemetry.Row{e})
}
