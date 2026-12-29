package httpapi

import (
	"crypto/hmac"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"lk-media-observer/internal/telemetry"
)

func equal(a, b string) bool { return a != "" && subtle.ConstantTimeCompare([]byte(a), []byte(b)) == 1 }

func bearer(r *http.Request) string {
	v, _ := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	return v
}

type scope struct {
	Room, Peer, JoinID string
	Exp                int64
	Purpose            string `json:"purpose,omitempty"`
}

func (a *server) sign(v string) string {
	mac := hmac.New(sha256.New, []byte(a.cfg.IngestKey))
	mac.Write([]byte("observer/v1/" + v))
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

func (a *server) mint(w http.ResponseWriter, r *http.Request) {
	if !equal(a.cfg.IngestKey, bearer(r)) {
		http.Error(w, "unauthorized", 401)
		return
	}
	var s scope
	if !read(w, r, &s) {
		return
	}
	roomGrant := s.Purpose == "" && s.Room != "" && s.Peer != "" && s.JoinID != "" && len(s.Room+s.Peer+s.JoinID) <= 240
	attemptGrant := s.Purpose == "attempt" && s.Room == "" && s.Peer == "" && telemetry.ValidAttemptID(s.JoinID)
	if !roomGrant && !attemptGrant {
		http.Error(w, "missing scope", 400)
		return
	}
	s.Exp = time.Now().Add(2 * time.Hour).Unix()
	raw, _ := json.Marshal(s)
	v := base64.RawURLEncoding.EncodeToString(raw)
	respond(w, map[string]any{"token": v + "." + a.sign(v), "expires": s.Exp})
}
