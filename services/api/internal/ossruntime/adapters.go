package ossruntime

import (
	"encoding/json"
	"net/http"

	authmw "github.com/exec/api/internal/http/middleware"
	"github.com/exec/api/internal/http/requestctx"
)

const (
	codeInferenceUnavailable = "inference_unavailable"
	msgOpenRouterMissing     = "OpenRouter API key is not configured."

	codeVoiceNotConfigured = "voice_not_configured"
	msgGeminiMissing       = "Gemini API key is not configured."
)

// InferenceAdapter dispatches /v1/inference/* to the active gateway or returns 503 when unconfigured.
type InferenceAdapter struct{ rt *Runtime }

func (a *InferenceAdapter) Decide(w http.ResponseWriter, r *http.Request) {
	if b, ok := a.bundle(w, r); ok {
		b.inference.Decide(w, r)
	}
}

func (a *InferenceAdapter) Models(w http.ResponseWriter, r *http.Request) {
	if b, ok := a.bundle(w, r); ok {
		b.inference.Models(w, r)
	}
}

func (a *InferenceAdapter) Chat(w http.ResponseWriter, r *http.Request) {
	if b, ok := a.bundle(w, r); ok {
		b.inference.Chat(w, r)
	}
}

func (a *InferenceAdapter) bundle(w http.ResponseWriter, r *http.Request) (*openRouterBundle, bool) {
	if !requireAuth(w, r) {
		return nil, false
	}
	b := a.rt.openRouter.Load()
	if b == nil {
		a.rt.logger().WarnContext(r.Context(), "oss inference request refused", "reason", "openrouter_not_configured")
		writeErrorEnvelope(w, r, http.StatusServiceUnavailable, codeInferenceUnavailable, msgOpenRouterMissing, false)
		return nil, false
	}
	return b, true
}

// MediaAdapter dispatches /v1/media/* to the active gateway or returns 503 when unconfigured.
type MediaAdapter struct{ rt *Runtime }

func (a *MediaAdapter) Models(w http.ResponseWriter, r *http.Request) {
	if b, ok := a.bundle(w, r); ok {
		b.media.Models(w, r)
	}
}

func (a *MediaAdapter) Images(w http.ResponseWriter, r *http.Request) {
	if b, ok := a.bundle(w, r); ok {
		b.media.Images(w, r)
	}
}

func (a *MediaAdapter) Audio(w http.ResponseWriter, r *http.Request) {
	if b, ok := a.bundle(w, r); ok {
		b.media.Audio(w, r)
	}
}

func (a *MediaAdapter) Transcribe(w http.ResponseWriter, r *http.Request) {
	if b, ok := a.bundle(w, r); ok {
		b.media.Transcribe(w, r)
	}
}

func (a *MediaAdapter) bundle(w http.ResponseWriter, r *http.Request) (*openRouterBundle, bool) {
	if !requireAuth(w, r) {
		return nil, false
	}
	b := a.rt.openRouter.Load()
	if b == nil {
		a.rt.logger().WarnContext(r.Context(), "oss media request refused", "reason", "openrouter_not_configured")
		writeErrorEnvelope(w, r, http.StatusServiceUnavailable, codeInferenceUnavailable, msgOpenRouterMissing, false)
		return nil, false
	}
	return b, true
}

// VoiceLiveAdapter dispatches /v1/voice/live or returns 503 when Gemini is unconfigured.
type VoiceLiveAdapter struct{ rt *Runtime }

func (a *VoiceLiveAdapter) Connect(w http.ResponseWriter, r *http.Request) {
	if !requireAuth(w, r) {
		return
	}
	b := a.rt.gemini.Load()
	if b == nil {
		a.rt.logger().WarnContext(r.Context(), "oss voice live request refused", "reason", "gemini_not_configured")
		writeErrorEnvelope(w, r, http.StatusServiceUnavailable, codeVoiceNotConfigured, msgGeminiMissing, false)
		return
	}
	if !requireLocalOrigin(w, r, func(reason string) {
		a.rt.logger().WarnContext(r.Context(), "oss voice live request refused", "reason", reason)
	}) {
		return
	}
	bound, release := b.bind(r)
	defer release()
	b.voiceLive.Connect(w, bound)
}

// DictationAdapter dispatches /v1/dictation/live or returns 503 when Gemini is unconfigured.
type DictationAdapter struct{ rt *Runtime }

func (a *DictationAdapter) Connect(w http.ResponseWriter, r *http.Request) {
	if !requireAuth(w, r) {
		return
	}
	b := a.rt.gemini.Load()
	if b == nil {
		a.rt.logger().WarnContext(r.Context(), "oss dictation request refused", "reason", "gemini_not_configured")
		writeErrorEnvelope(w, r, http.StatusServiceUnavailable, codeVoiceNotConfigured, msgGeminiMissing, false)
		return
	}
	if !requireLocalOrigin(w, r, func(reason string) {
		a.rt.logger().WarnContext(r.Context(), "oss dictation request refused", "reason", reason)
	}) {
		return
	}
	bound, release := b.bind(r)
	defer release()
	b.dictation.Connect(w, bound)
}

// VoicePreviewAdapter dispatches /v1/voice/preview or returns 503 when Gemini is unconfigured.
type VoicePreviewAdapter struct{ rt *Runtime }

func (a *VoicePreviewAdapter) Preview(w http.ResponseWriter, r *http.Request) {
	if !requireAuth(w, r) {
		return
	}
	b := a.rt.gemini.Load()
	if b == nil {
		a.rt.logger().WarnContext(r.Context(), "oss voice preview request refused", "reason", "gemini_not_configured")
		writeErrorEnvelope(w, r, http.StatusServiceUnavailable, codeVoiceNotConfigured, msgGeminiMissing, false)
		return
	}
	b.voicePreview.Preview(w, r)
}

func requireAuth(w http.ResponseWriter, r *http.Request) bool {
	if _, ok := authmw.Auth(r); !ok {
		writeErrorEnvelope(w, r, http.StatusUnauthorized, "unauthorized", "Authentication is required.", false)
		return false
	}
	return true
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func writeErrorEnvelope(w http.ResponseWriter, r *http.Request, status int, code, message string, retryable bool) {
	reqID := requestctx.ID(r.Context())
	if reqID == "" {
		reqID = w.Header().Get("X-Request-ID")
	}
	body := map[string]any{
		"code":       code,
		"message":    message,
		"request_id": reqID,
		"retryable":  retryable,
	}
	if retryable {
		body["action"] = map[string]string{"kind": "retry", "label": "Try again"}
	}
	writeJSON(w, status, map[string]any{"error": body})
}
