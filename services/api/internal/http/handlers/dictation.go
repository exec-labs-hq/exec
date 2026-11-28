package handlers

import (
	"errors"
	"net/http"

	"github.com/exec/api/internal/dictation"
	authmw "github.com/exec/api/internal/http/middleware"
)

// Dictation connects an authenticated desktop to the dictation relay.
type Dictation struct {
	Relay *dictation.Relay
}

// Connect upgrades the request to a WebSocket. Sign-in, the language tag and the person's socket
// limit are all checked before the upgrade, so each refusal is an ordinary HTTP status.
func (h *Dictation) Connect(w http.ResponseWriter, r *http.Request) {
	userID, ok := authmw.ClerkUserID(r)
	if !ok {
		writeError(w, r, http.StatusUnauthorized, "unauthorized", "Authentication is required.")
		return
	}
	language := r.URL.Query().Get("language")
	if !dictation.ValidLanguage(language) {
		writeError(w, r, http.StatusBadRequest, "invalid_request", "That language is not valid.")
		return
	}
	release, err := h.Relay.Acquire(userID)
	if errors.Is(err, dictation.ErrBusy) {
		writeError(w, r, http.StatusTooManyRequests, "dictation_busy", "Dictation is already running in other windows.")
		return
	}
	defer release()
	h.Relay.Serve(w, r, userID, language)
}
