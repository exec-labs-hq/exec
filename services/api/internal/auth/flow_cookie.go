package auth

import (
	"errors"
	"net/http"
	"time"

	"github.com/gorilla/securecookie"
)

const productionFlowCookieName = "__Host-vox_oauth"

type Flow struct {
	Version                int `json:"v"`
	State, Verifier, Nonce string
	ExpiresAt              time.Time
}
type FlowCookies struct {
	codec  *securecookie.SecureCookie
	name   string
	secure bool
	now    func() time.Time
}

func NewFlowCookies(hashKey, blockKey string, secure bool) *FlowCookies {
	c := securecookie.New([]byte(hashKey), []byte(blockKey))
	c.MaxAge(600)
	name := productionFlowCookieName
	if !secure {
		name = "vox_oauth_dev"
	}
	return &FlowCookies{codec: c, name: name, secure: secure, now: time.Now}
}
func (f *FlowCookies) Set(w http.ResponseWriter, flow Flow) error {
	value, e := f.codec.Encode(f.name, flow)
	if e != nil {
		return e
	}
	http.SetCookie(w, &http.Cookie{Name: f.name, Value: value, Path: "/", MaxAge: 600, HttpOnly: true, Secure: f.secure, SameSite: http.SameSiteLaxMode})
	return nil
}
func (f *FlowCookies) Read(r *http.Request) (Flow, error) {
	c, e := r.Cookie(f.name)
	if e != nil {
		return Flow{}, errors.New("missing flow cookie")
	}
	var flow Flow
	if e = f.codec.Decode(f.name, c.Value, &flow); e != nil {
		return Flow{}, errors.New("invalid flow cookie")
	}
	if flow.Version != 1 || flow.State == "" || flow.Verifier == "" || flow.Nonce == "" || !f.now().Before(flow.ExpiresAt) {
		return Flow{}, errors.New("expired flow cookie")
	}
	return flow, nil
}
func (f *FlowCookies) Clear(w http.ResponseWriter) {
	http.SetCookie(w, &http.Cookie{Name: f.name, Path: "/", MaxAge: -1, HttpOnly: true, Secure: f.secure, SameSite: http.SameSiteLaxMode})
}
