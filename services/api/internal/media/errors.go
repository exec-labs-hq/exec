package media

import (
	"log/slog"
	"net/http"
	"strconv"
	"time"

	"github.com/exec/api/internal/inference"
)

func fail(w http.ResponseWriter, r *http.Request, err error) {
	typed := inference.AsError(err)
	code, message, status, retryable := "provider_unavailable", "The media model is unavailable.", http.StatusBadGateway, typed.Retryable()
	switch typed.Kind {
	case inference.KindInvalidRequest:
		code, message, status = "invalid_request", "The media request is not valid.", http.StatusBadRequest
		if typed.Detail != "" {
			message = typed.Detail
		}
	case inference.KindTooLarge:
		code, message, status = "invalid_request", "The media request is too large.", http.StatusRequestEntityTooLarge
	case inference.KindModelNotAllowed, inference.KindNotSupported:
		code, message, status = "model_not_allowed", "That media model is not available.", http.StatusBadRequest
	case inference.KindQuotaExceeded:
		code, message, status = "budget_exceeded", "You reached your usage limit.", http.StatusTooManyRequests
	case inference.KindRateLimited:
		code, message, status = "concurrency_limited", "Too many media requests are running.", http.StatusTooManyRequests
	case inference.KindForbidden:
		code, message = "provider_rejected", "The media model declined this request."
	case inference.KindOutOfCredits:
		// Final and generic on the wire; the specific cause stays in the internal log.
		code, message, retryable = "media_generation_unavailable", "Media generation is unavailable right now. Try again later.", false
	case inference.KindTimeout:
		code, message, status = "timeout", "The media model took too long to respond.", http.StatusGatewayTimeout
	case inference.KindCanceled:
		code, message, status = "canceled", "The media request was canceled.", http.StatusRequestTimeout
	case inference.KindIdempotencyInProgress:
		code, message, status = "idempotency_in_progress", "This request is still running.", http.StatusConflict
	case inference.KindIdempotencyOutcomeUnknown:
		code, message, status = "idempotency_outcome_unknown", "An earlier attempt may have been processed, so it was not sent again.", http.StatusConflict
	case inference.KindAlreadySettled:
		code, message, status = "already_settled", "This audio was already created. Try again to make a new one.", http.StatusConflict
	case inference.KindIdempotencyMismatch:
		code, message, status = "idempotency_key_reuse", "This key belongs to a different request.", http.StatusUnprocessableEntity
	case inference.KindInternal:
		code, message, status = "internal", "The media request could not be completed.", http.StatusInternalServerError
	}
	if typed.RetryAfter > 0 && retryable {
		w.Header().Set("Retry-After", strconv.FormatInt(int64((typed.RetryAfter+time.Second-1)/time.Second), 10))
	}
	// Provider text can contain prompts and credentials. Log classification only.
	slog.WarnContext(r.Context(), "media request failed", "kind", typed.Kind, "provider", typed.Provider, "status", typed.Status)
	writeFailureWithGeneration(w, r, status, code, message, retryable, typed.GenerationID)
}

func writeFailure(w http.ResponseWriter, r *http.Request, status int, code, message string, retryable bool) {
	writeFailureWithGeneration(w, r, status, code, message, retryable, "")
}

func writeFailureWithGeneration(w http.ResponseWriter, _ *http.Request, status int, code, message string, retryable bool, generationID string) {
	failure := map[string]any{"code": code, "message": message, "request_id": w.Header().Get("X-Request-ID"), "retryable": retryable}
	if generationID != "" {
		failure["generation_id"] = generationID
	}
	if retryable {
		failure["action"] = map[string]string{"kind": "retry", "label": "Try again"}
	}
	writeJSON(w, status, map[string]any{"error": failure})
}
