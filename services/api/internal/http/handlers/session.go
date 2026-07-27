package handlers

import (
	"errors"
	"github.com/exec/api/internal/auth"
	authmw "github.com/exec/api/internal/http/middleware"
	"net/http"
)

type Sessions struct{ Service *auth.SessionService }

func (h *Sessions) Exchange(w http.ResponseWriter, r *http.Request) {
	var b struct {
		Code       string `json:"code"`
		DeviceID   string `json:"device_id"`
		DeviceName string `json:"device_name"`
	}
	if decodeJSON(w, r, &b) != nil {
		writeError(w, r, 400, "invalid_request", "Request could not be processed.")
		return
	}
	p, e := h.Service.Exchange(r.Context(), b.Code, b.DeviceID, b.DeviceName)
	if e != nil {
		writeError(w, r, 401, "invalid_login_code", "Login code is invalid or expired.")
		return
	}
	writeJSON(w, 200, p)
}
func (h *Sessions) Refresh(w http.ResponseWriter, r *http.Request) {
	var b struct {
		RefreshToken string `json:"refresh_token"`
	}
	if decodeJSON(w, r, &b) != nil {
		writeError(w, r, 400, "invalid_request", "Request could not be processed.")
		return
	}
	p, e := h.Service.Refresh(r.Context(), b.RefreshToken)
	if e != nil {
		code := "invalid_refresh_token"
		if errors.Is(e, auth.ErrAbsoluteExpired) {
			code = "session_absolute_expired"
		}
		writeError(w, r, 401, code, "Session could not be refreshed.")
		return
	}
	writeJSON(w, 200, p)
}
func (h *Sessions) Logout(w http.ResponseWriter, r *http.Request) {
	p, _ := authmw.Principal(r)
	_ = h.Service.Logout(r.Context(), p.SessionID)
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(204)
}
