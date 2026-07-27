package handlers

import (
	"crypto/subtle"
	"net/http"
	"net/url"

	"github.com/exec/api/internal/auth"
)

type Auth struct {
	Login       *auth.LoginService
	Cookies     *auth.FlowCookies
	AppCallback string
}

func (h *Auth) GoogleStart(w http.ResponseWriter, r *http.Request) {
	flow, target, err := h.Login.NewFlow()
	if err != nil {
		http.Error(w, "sign in unavailable", http.StatusServiceUnavailable)
		return
	}
	if err = h.Cookies.Set(w, flow); err != nil {
		http.Error(w, "sign in unavailable", http.StatusServiceUnavailable)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	http.Redirect(w, r, target, http.StatusFound)
}
func (h *Auth) GoogleCallback(w http.ResponseWriter, r *http.Request) {
	h.Cookies.Clear(w)
	w.Header().Set("Cache-Control", "no-store")
	flow, err := h.Cookies.Read(r)
	state := r.URL.Query().Get("state")
	code := r.URL.Query().Get("code")
	if err != nil || state == "" || code == "" || len(state) > 128 || len(code) > 4096 || subtle.ConstantTimeCompare([]byte(state), []byte(flow.State)) != 1 {
		h.redirect(w, r, "", "sign_in_failed")
		return
	}
	loginCode, err := h.Login.ExchangeGoogle(r.Context(), code, flow)
	if err != nil {
		h.redirect(w, r, "", "sign_in_failed")
		return
	}
	h.redirect(w, r, loginCode, "")
}
func (h *Auth) redirect(w http.ResponseWriter, r *http.Request, code, problem string) {
	u, _ := url.Parse(h.AppCallback)
	q := u.Query()
	if code != "" {
		q.Set("code", code)
	} else {
		q.Set("error", problem)
	}
	u.RawQuery = q.Encode()
	http.Redirect(w, r, u.String(), http.StatusFound)
}
