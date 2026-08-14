package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"

	"github.com/exec/api/internal/clerkwebhooks"
	svix "github.com/svix/svix-webhooks/go"
)

const maxClerkWebhookBytes = 256 << 10

// EventProcessor applies one verified delivery. The handler owns transport
// concerns only: body bounds, signature verification, and envelope decoding.
// All mirror mutation lives behind this seam in one transaction.
type EventProcessor interface {
	Process(ctx context.Context, svixID, eventType string, data json.RawMessage) error
}

// ClerkWebhook is the single public Clerk webhook endpoint.
type ClerkWebhook struct {
	Events        EventProcessor
	SigningSecret string
}

func (h *ClerkWebhook) Handle(w http.ResponseWriter, r *http.Request) {
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxClerkWebhookBytes))
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			writeError(w, r, http.StatusRequestEntityTooLarge, "webhook_too_large", "Webhook payload is too large.")
			return
		}
		writeError(w, r, http.StatusBadRequest, "invalid_webhook", "Webhook payload could not be read.")
		return
	}
	// Verify the raw bytes before decoding them. Decoding first would let an
	// unsigned payload influence parsing behaviour.
	if !verifyClerkWebhook(body, r.Header, h.SigningSecret) {
		writeError(w, r, http.StatusBadRequest, "invalid_webhook", "Webhook could not be verified.")
		return
	}
	var event clerkwebhooks.Envelope
	if json.Unmarshal(body, &event) != nil || event.Type == "" {
		writeError(w, r, http.StatusBadRequest, "invalid_webhook", "Webhook payload is invalid.")
		return
	}
	if h.Events == nil {
		writeError(w, r, http.StatusServiceUnavailable, "webhook_unavailable", "Webhook could not be processed.")
		return
	}
	switch err := h.Events.Process(r.Context(), r.Header.Get("svix-id"), event.Type, event.Data); {
	case err == nil:
	case errors.Is(err, clerkwebhooks.ErrInvalidPayload):
		writeError(w, r, http.StatusBadRequest, "invalid_webhook", "Webhook payload is invalid.")
		return
	default:
		// A 5xx makes Svix redeliver. The delivery ID was rolled back with the
		// failed transaction, so the retry applies exactly once.
		writeError(w, r, http.StatusInternalServerError, "webhook_failed", "Webhook could not be processed.")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func verifyClerkWebhook(body []byte, header http.Header, signingSecret string) bool {
	verifier, err := svix.NewWebhook(strings.TrimSpace(signingSecret))
	return err == nil && verifier.Verify(body, header) == nil
}
