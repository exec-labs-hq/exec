package ossruntime

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"

	authmw "github.com/exec/api/internal/http/middleware"
)

const maxProvidersBodyBytes = 8 << 10

type updateProvidersRequest struct {
	GeminiAPIKey     string `json:"gemini_api_key"`
	OpenRouterAPIKey string `json:"openrouter_api_key"`
}

// ProvidersHandler serves loopback-only GET and PUT /v1/oss/providers endpoints.
type ProvidersHandler struct{ rt *Runtime }

// Get returns current OSS provider configuration booleans to authenticated loopback callers.
func (h *ProvidersHandler) Get(w http.ResponseWriter, r *http.Request) {
	if !h.requireLoopback(w, r) || !h.requireBearer(w, r) {
		return
	}
	writeProvidersSnapshot(w, h.rt.providersSnapshot())
}

// Put hot-swaps Gemini and OpenRouter provider credentials from loopback callers.
func (h *ProvidersHandler) Put(w http.ResponseWriter, r *http.Request) {
	if !h.requireLoopback(w, r) {
		return
	}
	if !h.requireBearer(w, r) {
		return
	}
	var payload updateProvidersRequest
	if !h.decodePayload(w, r, &payload) {
		return
	}
	// Older desktop clients can still send an unconditional update. A supplied
	// If-Match only accepts the exact strong ETag issued for the current save.
	var ifMatch *string
	if values := r.Header.Values("If-Match"); len(values) > 0 {
		value := strings.TrimSpace(strings.Join(values, ","))
		ifMatch = &value
	}
	snapshot, err := h.rt.updateProviders(r.Context(), ifMatch, payload.GeminiAPIKey, payload.OpenRouterAPIKey)
	if err != nil {
		h.writeUpdateError(w, r, err)
		return
	}
	h.rt.logger().InfoContext(
		r.Context(),
		"oss providers updated",
		"gemini_configured", snapshot.status.GeminiConfigured,
		"openrouter_configured", snapshot.status.OpenRouterConfigured,
	)
	writeProvidersSnapshot(w, snapshot)
}

func writeProvidersSnapshot(w http.ResponseWriter, snapshot providersSnapshot) {
	w.Header().Set("ETag", snapshot.etag)
	writeJSON(w, http.StatusOK, snapshot.status)
}

func (h *ProvidersHandler) writeUpdateError(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, ErrInvalidAPIKey):
		h.rt.logger().WarnContext(r.Context(), "oss providers update rejected", "reason", "invalid_api_key")
		writeErrorEnvelope(w, r, http.StatusBadRequest, "invalid_api_key", "API key format is invalid.", false)
	case errors.Is(err, errProvidersPrecondition):
		h.rt.logger().DebugContext(r.Context(), "oss providers update refused", "reason", "stale_revision")
		writeErrorEnvelope(w, r, http.StatusPreconditionFailed, "provider_config_conflict", "Provider configuration changed. Refresh and try again.", true)
	case errors.Is(err, context.Canceled), errors.Is(err, context.DeadlineExceeded):
		h.rt.logger().DebugContext(r.Context(), "oss providers update canceled")
		writeErrorEnvelope(w, r, http.StatusRequestTimeout, "request_canceled", "Provider configuration update was canceled.", true)
	default:
		h.rt.logger().ErrorContext(r.Context(), "oss providers update failed", "code", "provider_init_failed")
		writeErrorEnvelope(w, r, http.StatusInternalServerError, "internal", "Provider configuration could not be updated.", false)
	}
}

func (h *ProvidersHandler) requireLoopback(w http.ResponseWriter, r *http.Request) bool {
	if !authmw.IsLoopbackRemote(r.RemoteAddr) {
		h.rt.logger().WarnContext(r.Context(), "oss providers request refused", "reason", "non_loopback")
		writeErrorEnvelope(w, r, http.StatusForbidden, "forbidden", "OSS provider configuration is restricted to loopback.", false)
		return false
	}
	if !authmw.IsLoopbackHost(r.Host) {
		h.rt.logger().WarnContext(r.Context(), "oss providers request refused", "reason", "non_loopback_host")
		writeErrorEnvelope(w, r, http.StatusForbidden, "forbidden", "OSS provider configuration requires a loopback Host header.", false)
		return false
	}
	return true
}

func (h *ProvidersHandler) requireBearer(w http.ResponseWriter, r *http.Request) bool {
	scheme, rest, ok := strings.Cut(strings.TrimSpace(r.Header.Get("Authorization")), " ")
	if ok && strings.EqualFold(scheme, "bearer") && h.rt.cfg.Tokens != nil &&
		h.rt.cfg.Tokens.Verify(strings.TrimSpace(rest)) {
		return true
	}
	h.rt.logger().WarnContext(r.Context(), "oss providers request rejected", "reason", "unauthorized")
	writeErrorEnvelope(w, r, http.StatusUnauthorized, "unauthorized", "Authentication is required.", false)
	return false
}

func (h *ProvidersHandler) decodePayload(w http.ResponseWriter, r *http.Request, dst *updateProvidersRequest) bool {
	if ct := strings.TrimSpace(r.Header.Get("Content-Type")); ct != "" && !strings.HasPrefix(strings.ToLower(ct), "application/json") {
		h.rt.logger().WarnContext(r.Context(), "oss providers update rejected", "reason", "invalid_content_type")
		writeErrorEnvelope(w, r, http.StatusBadRequest, "invalid_request", "The request must be valid JSON.", false)
		return false
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxProvidersBodyBytes)
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			h.rt.logger().WarnContext(r.Context(), "oss providers update rejected", "reason", "request_too_large")
			writeErrorEnvelope(w, r, http.StatusRequestEntityTooLarge, "request_too_large", "The request is too large.", false)
			return false
		}
		h.rt.logger().WarnContext(r.Context(), "oss providers update rejected", "reason", "invalid_json")
		writeErrorEnvelope(w, r, http.StatusBadRequest, "invalid_request", "The request is not valid JSON for this endpoint.", false)
		return false
	}
	var trailing any
	if err := dec.Decode(&trailing); !errors.Is(err, io.EOF) {
		h.rt.logger().WarnContext(r.Context(), "oss providers update rejected", "reason", "trailing_json")
		writeErrorEnvelope(w, r, http.StatusBadRequest, "invalid_request", "The request is not valid JSON for this endpoint.", false)
		return false
	}
	return true
}
