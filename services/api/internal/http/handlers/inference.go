package handlers

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"strconv"
	"time"

	authmw "github.com/exec/api/internal/http/middleware"
	"github.com/exec/api/internal/http/requestctx"
	"github.com/exec/api/internal/inference"
)

// Request body bounds. A decision state fits Jev's 32k-token context; a chat
// transcript may be larger.
const (
	decisionRequestBytes = 128 << 10
	chatRequestBytes     = 1 << 20
)

// InferenceGateway is the slice of *inference.Gateway these handlers use.
type InferenceGateway interface {
	Chat(context.Context, inference.Owner, inference.ChatRequest) (inference.ChatResponse, error)
	ChatStream(context.Context, inference.Owner, inference.ChatRequest) (inference.ChatStream, error)
	Decide(context.Context, inference.Owner, inference.DecisionRequest) (inference.DecisionResponse, error)
	DecideOnce(context.Context, inference.Owner, string, inference.DecisionRequest) (inference.DecisionResponse, bool, error)
	Models(context.Context) ([]inference.Model, error)
	Aliases() map[string]string
}

// Inference serves the model gateway to any signed-in user. The verified
// session is the only gate; an active organization is recorded on usage as a
// billing label but is never required.
type Inference struct {
	Gateway InferenceGateway
	Logger  *slog.Logger
}

// owner derives attribution from the verified session only, never the body.
func (h *Inference) owner(w http.ResponseWriter, r *http.Request) (inference.Owner, bool) {
	auth, ok := authmw.Auth(r)
	if !ok {
		writeError(w, r, http.StatusUnauthorized, "unauthorized", "Authentication is required.")
		return inference.Owner{}, false
	}
	return inference.Owner{UserID: auth.UserID, OrganizationID: auth.ActiveOrganizationID}, true
}

// decode reads a bounded JSON body and reports failures in the house format.
func (h *Inference) decode(w http.ResponseWriter, r *http.Request, dst any, limit int64) bool {
	err := decodeJSONLimit(w, r, dst, limit)
	switch {
	case err == nil:
		return true
	case errors.Is(err, errRequestTooLarge):
		writeErrorRetryable(w, http.StatusRequestEntityTooLarge, "request_too_large", "The request is too large.", false)
	default:
		writeErrorRetryable(w, http.StatusBadRequest, "invalid_request", "The request is not valid JSON for this endpoint.", false)
	}
	return false
}

// inferenceFailure is the client-facing form of one inference error Kind.
type inferenceFailure struct {
	status    int
	code      string
	message   string
	retryable bool
}

// failureFor maps every Kind to a status, code, and fixed copy. Provider text
// never reaches the client. A provider 401 or 403 concerns Exec's server
// credentials, so it is never surfaced as 401/403, which would sign the user out.
func failureFor(err *inference.Error) inferenceFailure {
	const unavailable = "The model is temporarily unavailable."
	switch err.Kind {
	case inference.KindInvalidRequest:
		message := "The request is not valid."
		if err.Detail != "" {
			message = err.Detail
		}
		return inferenceFailure{http.StatusBadRequest, "invalid_request", message, false}
	case inference.KindModelNotAllowed:
		return inferenceFailure{http.StatusBadRequest, "model_not_allowed", "That model is not available.", false}
	case inference.KindNotSupported:
		return inferenceFailure{http.StatusBadRequest, "not_supported", "That model can't handle this kind of request.", false}
	case inference.KindTooLarge:
		return inferenceFailure{http.StatusRequestEntityTooLarge, "request_too_large", "The request is too large for that model.", false}
	case inference.KindRateLimited:
		return inferenceFailure{http.StatusTooManyRequests, "rate_limited", "Too many requests right now. Try again shortly.", true}
	case inference.KindQuotaExceeded:
		return inferenceFailure{http.StatusTooManyRequests, "usage_limit_reached", "You've reached your usage limit for now. Try again later.", false}
	case inference.KindTimeout:
		return inferenceFailure{http.StatusGatewayTimeout, "inference_timeout", "The model took too long to respond.", true}
	case inference.KindForbidden:
		return inferenceFailure{http.StatusBadGateway, "inference_declined", "The model provider declined this request.", false}
	case inference.KindOutOfCredits:
		return inferenceFailure{http.StatusServiceUnavailable, "inference_unavailable", unavailable, false}
	case inference.KindProviderCredentials, inference.KindModelUnavailable, inference.KindUpstreamRejected:
		return inferenceFailure{http.StatusBadGateway, "inference_unavailable", unavailable, false}
	case inference.KindIdempotencyInProgress:
		return inferenceFailure{http.StatusConflict, "idempotency_in_progress", "This request is still being processed. Try again shortly.", true}
	case inference.KindIdempotencyOutcomeUnknown:
		return inferenceFailure{http.StatusConflict, "idempotency_outcome_unknown", "An earlier attempt of this request may already have been processed, so it was not sent again.", false}
	case inference.KindIdempotencyMismatch:
		return inferenceFailure{http.StatusUnprocessableEntity, "idempotency_key_reuse", "That idempotency key was already used for a different request.", false}
	case inference.KindUpstreamBusy, inference.KindMeteringUnavailable, inference.KindCanceled:
		// Canceled while the client is still here means the server stopped
		// the call, for example while shutting down; another attempt will run.
		return inferenceFailure{http.StatusServiceUnavailable, "inference_unavailable", unavailable, true}
	case inference.KindUpstreamFailure, inference.KindNetwork, inference.KindBadResponse:
		return inferenceFailure{http.StatusBadGateway, "inference_unavailable", unavailable, true}
	default:
		return inferenceFailure{http.StatusInternalServerError, "internal", "The request could not be completed.", false}
	}
}

// fail writes an inference error response and logs its internal detail.
func (h *Inference) fail(w http.ResponseWriter, r *http.Request, err error) {
	typed := inference.AsError(err)
	if typed.Kind == inference.KindCanceled && r.Context().Err() != nil {
		return // the client left; there is nobody to answer
	}
	h.log(r, typed)
	failure := failureFor(typed)
	if typed.RetryAfter > 0 && failure.retryable {
		seconds := int((typed.RetryAfter + time.Second - 1) / time.Second)
		w.Header().Set("Retry-After", strconv.Itoa(seconds))
	}
	writeErrorRetryable(w, failure.status, failure.code, failure.message, failure.retryable)
}

// log records what the client cannot see. Our own refusals (validation and
// per-user limits) are the caller's doing and are logged at debug. Anything a
// provider returned is logged at warn or above, including its 400s: an
// unknown model ID or a misrouted model is an operator signal even when the
// client caused it.
//
// The provider's own message is logged only at debug. It can quote the
// request (moderation and validation errors often do), and prompts are never
// stored, so it is for local diagnosis only, never for retained logs.
func (h *Inference) log(r *http.Request, err *inference.Error) {
	logger := h.Logger
	if logger == nil {
		logger = slog.Default()
	}
	level := slog.LevelWarn
	switch err.Kind {
	case inference.KindInvalidRequest, inference.KindModelNotAllowed, inference.KindNotSupported,
		inference.KindRateLimited, inference.KindQuotaExceeded:
		if err.Status == 0 {
			level = slog.LevelDebug
		}
	case inference.KindInternal, inference.KindProviderCredentials, inference.KindOutOfCredits,
		inference.KindMeteringUnavailable:
		level = slog.LevelError
	}
	requestID := requestctx.ID(r.Context())
	logger.Log(r.Context(), level, "inference request failed",
		"kind", string(err.Kind), "provider", err.Provider, "status", err.Status,
		"cause", errorText(err.Err), "request_id", requestID)
	if err.Upstream != "" {
		logger.DebugContext(r.Context(), "inference provider message", "request_id", requestID, "upstream", err.Upstream)
	}
}

func errorText(err error) string {
	if err == nil {
		return ""
	}
	return err.Error()
}
