package handlers

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"

	authmw "github.com/exec/api/internal/http/middleware"
	"github.com/exec/api/internal/realtime"
)

// Realtime issues ephemeral OpenAI realtime client secrets to authenticated
// clients. The long-lived provider key stays inside the Minter and never
// reaches the sidecar (feature 2026-07-27, T12).
type Realtime struct {
	Minter *realtime.Minter
}

type clientSecretRequest struct {
	Model string `json:"model"`
	Voice string `json:"voice"`
}

// ClientSecret mints and returns only the short-lived secret. Auth is required:
// an unauthenticated caller must never be able to spend the server key.
func (h *Realtime) ClientSecret(w http.ResponseWriter, r *http.Request) {
	if _, ok := authmw.ClerkUserID(r); !ok {
		writeError(w, r, http.StatusUnauthorized, "unauthorized", "Authentication is required.")
		return
	}
	var request clientSecretRequest
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8<<10))
	if err := decoder.Decode(&request); err != nil && !errors.Is(err, io.EOF) {
		writeError(w, r, http.StatusBadRequest, "invalid_request", "Couldn't start voice right now.")
		return
	}
	secret, err := h.Minter.Mint(r.Context(), request.Model, request.Voice)
	if err != nil {
		// The upstream error body is never forwarded; it may contain provider
		// detail the client has no business seeing.
		writeError(w, r, http.StatusBadGateway, "realtime_unavailable", "Voice is temporarily unavailable.")
		return
	}
	writeJSON(w, http.StatusOK, secret)
}
