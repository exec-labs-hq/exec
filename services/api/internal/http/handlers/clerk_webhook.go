package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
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
		slog.WarnContext(r.Context(), "clerk webhook signature verification failed")
		writeError(w, r, http.StatusBadRequest, "invalid_webhook", "Webhook could not be verified.")
		return
	}
	var event clerkwebhooks.Envelope
	if json.Unmarshal(body, &event) != nil || event.Type == "" {
		writeError(w, r, http.StatusBadRequest, "invalid_webhook", "Webhook payload is invalid.")
		return
	}
	if h.Events == nil {
		slog.ErrorContext(r.Context(), "clerk webhook received but no processor is configured", "event_type", event.Type)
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
		slog.ErrorContext(r.Context(), "clerk webhook processing failed",
			"event_type", event.Type, "svix_id", r.Header.Get("svix-id"), "error", err)
		writeError(w, r, http.StatusInternalServerError, "webhook_failed", "Webhook could not be processed.")
		return
	}
	slog.InfoContext(r.Context(), "clerk webhook processed", "event_type", event.Type, "svix_id", r.Header.Get("svix-id"))
	w.WriteHeader(http.StatusNoContent)
}

func verifyClerkWebhook(body []byte, header http.Header, signingSecret string) bool {
	verifier, err := svix.NewWebhook(strings.TrimSpace(signingSecret))
	return err == nil && verifier.Verify(body, header) == nil
}
