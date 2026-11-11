package handlers

import (
	"errors"
	"net/http"

	authmw "github.com/exec/api/internal/http/middleware"
	"github.com/exec/api/internal/voicelive"
)

// VoiceLive connects an authenticated desktop to a GPT-Live session through the relay.
type VoiceLive struct {
	Relay *voicelive.Relay
}

// Connect upgrades the request to a WebSocket. Auth is required, and the person's session limit is
// checked before the upgrade so a refusal is an ordinary HTTP status.
func (h *VoiceLive) Connect(w http.ResponseWriter, r *http.Request) {
	userID, ok := authmw.ClerkUserID(r)
	if !ok {
		writeError(w, r, http.StatusUnauthorized, "unauthorized", "Authentication is required.")
		return
	}
	release, err := h.Relay.Acquire(userID)
	if errors.Is(err, voicelive.ErrBusy) {
		writeError(w, r, http.StatusTooManyRequests, "voice_busy", "Voice is already running in other windows.")
		return
	}
	defer release()
	h.Relay.Serve(w, r, userID)
}
