package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	authmw "github.com/exec/api/internal/http/middleware"
	"github.com/exec/api/internal/inference"
)

const (
	maxCompletionRequestBytes = 1 << 20
	completionHardTimeout     = 5 * time.Minute
)

type Completions struct {
	Client   *inference.Client
	Recorder inference.Recorder
}

func (h *Completions) Stream(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), completionHardTimeout)
	defer cancel()
	r = r.WithContext(ctx)
	principal, ok := authmw.Principal(r)
	if !ok {
		writeError(w, r, http.StatusUnauthorized, "unauthorized", "Authentication is required.")
		return
	}
	var in inference.CompletionRequest
	if err := decodeCompletionRequest(w, r, &in); err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_request", "Completion request is invalid.")
		return
	}
	if !allowedCompletionProvider(in.Provider) || strings.TrimSpace(in.Model) == "" {
		writeError(w, r, http.StatusUnprocessableEntity, "unsupported_model", "Provider or model is not supported.")
		return
	}
	requestID := w.Header().Get("X-Request-ID")
	started := time.Now()
	record := inference.UsageRecord{
		ID: uuid.New(), UserID: principal.UserID, SessionID: principal.SessionID,
		ThreadID: in.ThreadID, RequestID: requestID, BifrostRequestID: requestID,
		Capability: "completion", Path: "bifrost", Provider: in.Provider,
		ModelRequested: in.Model, Status: "error", CostSource: "bifrost",
		CostAccuracy: "unknown", CostStatus: "pending", CreatedAt: started.UTC(),
	}
	if r.ContentLength > 0 {
		record.BytesIn = r.ContentLength
	}
	defer func() {
		record.TotalMS = time.Since(started).Milliseconds()
		if h.Recorder != nil {
			h.Recorder.Record(record)
		}
	}()

	opened := time.Now()
	resp, err := h.Client.StreamCompletion(r.Context(), principal.UserID.String(), requestID, in)
	record.OpenMS = time.Since(opened).Milliseconds()
	if err != nil {
		record.ErrorCode = "provider_unavailable"
		var upstream *inference.UpstreamError
		if errors.As(err, &upstream) && upstream.Status >= 400 && upstream.Status < 500 {
			record.ErrorCode = "provider_error"
		}
		writeError(w, r, http.StatusBadGateway, record.ErrorCode, "Inference provider is unavailable.")
		return
	}
	defer resp.Body.Close()

	flusher, ok := w.(http.Flusher)
	if !ok {
		record.ErrorCode = "stream_unsupported"
		writeError(w, r, http.StatusInternalServerError, "internal", "Streaming is unavailable.")
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache, no-store")
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	first := true
	emit := func(ev inference.CompletionEvent) error {
		if first {
			record.FirstByteMS = time.Since(started).Milliseconds()
			first = false
		}
		if err := writeSSE(w, "message", ev); err != nil {
			return err
		}
		flusher.Flush()
		return nil
	}
	summary, streamErr := inference.ParseCompletionStream(resp.Body, emit)
	record.InputTokens = summary.InputTokens
	record.OutputTokens = summary.OutputTokens
	record.ReasoningTokens = summary.ReasoningTokens
	record.CachedReadTokens = summary.CacheReadTokens
	record.CachedWriteTokens = summary.CacheWriteTokens
	record.TotalTokens = summary.TotalTokens
	record.EventCount = summary.EventCount
	record.BytesOut = summary.BytesOut
	record.ProviderMS = summary.ProviderMS
	if summary.Provider != "" {
		record.Provider = summary.Provider
	}
	record.ModelResolved = summary.Model
	if summary.HasCost {
		record.InputCostUSD = summary.InputCostUSD
		record.OutputCostUSD = summary.OutputCostUSD
		record.ReasoningCostUSD = summary.ReasoningCostUSD
		record.TotalCostUSD = summary.TotalCostUSD
		record.CostAccuracy = "provider_reported"
		record.CostStatus = "final"
	}
	if streamErr != nil {
		if errors.Is(r.Context().Err(), context.Canceled) {
			record.Status = "canceled"
			record.ErrorCode = "canceled"
			return
		}
		if errors.Is(r.Context().Err(), context.DeadlineExceeded) {
			record.Status = "timed_out"
			record.ErrorCode = "timed_out"
			_ = writeSSE(w, "error", map[string]any{"error": map[string]any{
				"code": "timed_out", "message": "Inference timed out.",
				"request_id": requestID, "retryable": true,
			}})
			flusher.Flush()
			return
		}
		record.ErrorCode = "provider_error"
		_ = writeSSE(w, "error", map[string]any{"error": map[string]any{
			"code": "provider_error", "message": "Inference stream failed.",
			"request_id": requestID, "retryable": true,
			"action": map[string]string{"kind": "retry", "label": "Try again"},
		}})
		flusher.Flush()
		return
	}
	record.Status = "ok"
	_ = writeSSE(w, "done", map[string]string{"request_id": requestID})
	flusher.Flush()
}

func decodeCompletionRequest(w http.ResponseWriter, r *http.Request, dst any) error {
	if !strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") {
		return errors.New("content type")
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxCompletionRequestBytes)
	d := json.NewDecoder(r.Body)
	d.DisallowUnknownFields()
	if err := d.Decode(dst); err != nil {
		return err
	}
	var extra any
	if err := d.Decode(&extra); !errors.Is(err, io.EOF) {
		return errors.New("trailing json")
	}
	return nil
}

func allowedCompletionProvider(provider string) bool {
	return provider == "anthropic" || provider == "openai"
}

func writeSSE(w io.Writer, event string, value any) error {
	b, err := json.Marshal(value)
	if err != nil {
		return err
	}
	_, err = io.WriteString(w, "event: "+event+"\ndata: "+string(b)+"\n\n")
	return err
}
