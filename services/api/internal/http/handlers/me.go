package handlers

import (
	authmw "github.com/exec/api/internal/http/middleware"
	"github.com/exec/api/internal/users"
	"golang.org/x/text/language"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"
)

type Me struct{ Users *users.Repository }

func (h *Me) Get(w http.ResponseWriter, r *http.Request) {
	p, _ := authmw.Principal(r)
	u, e := h.Users.GetActiveByID(r.Context(), p.UserID)
	if e != nil {
		writeError(w, r, 404, "account_not_found", "Account was not found.")
		return
	}
	writeJSON(w, 200, map[string]any{"user": u})
}
func (h *Me) Patch(w http.ResponseWriter, r *http.Request) {
	var b struct {
		DisplayName *string `json:"display_name"`
		Locale      *string `json:"locale"`
	}
	if decodeJSON(w, r, &b) != nil || b.DisplayName == nil && b.Locale == nil {
		writeError(w, r, 400, "invalid_request", "Request could not be processed.")
		return
	}
	if b.DisplayName != nil {
		v := strings.TrimSpace(*b.DisplayName)
		if utf8.RuneCountInString(v) < 1 || utf8.RuneCountInString(v) > 100 {
			writeError(w, r, 422, "invalid_profile", "Profile fields are invalid.")
			return
		}
		b.DisplayName = &v
	}
	if b.Locale != nil && *b.Locale != "" {
		if len(*b.Locale) > 35 {
			writeError(w, r, 422, "invalid_profile", "Profile fields are invalid.")
			return
		}
		if _, e := language.Parse(*b.Locale); e != nil {
			writeError(w, r, 422, "invalid_profile", "Profile fields are invalid.")
			return
		}
	}
	p, _ := authmw.Principal(r)
	u, e := h.Users.UpdateOwnedProfile(r.Context(), p.UserID, users.OwnedProfilePatch{DisplayName: b.DisplayName, Locale: b.Locale}, time.Now().UTC())
	if e != nil {
		writeError(w, r, 404, "account_not_found", "Account was not found.")
		return
	}
	writeJSON(w, 200, map[string]any{"user": u})
}
func (h *Me) Delete(w http.ResponseWriter, r *http.Request) {
	p, _ := authmw.Principal(r)
	if e := h.Users.SoftDeleteAndRevoke(r.Context(), p.UserID, time.Now().UTC()); e != nil {
		writeError(w, r, 500, "internal_error", "Request could not be processed.")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(204)
}
