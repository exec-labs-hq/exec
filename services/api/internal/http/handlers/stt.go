package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
	"github.com/google/uuid"
	authmw "github.com/exec/api/internal/http/middleware"
	"github.com/exec/api/internal/inference"
)

type STT struct {
	Bifrost      *inference.Client
	Deepgram     *inference.Deepgram
	Recorder     inference.Recorder
	Pricing      *inference.PricingCatalog
	DefaultModel string
}
type sttStart struct {
	Type, Provider, Model, Language string
	ThreadID                        *uuid.UUID `json:"thread_id,omitempty"`
	Audio                           struct {
		Encoding   string `json:"encoding"`
		SampleRate int    `json:"sample_rate"`
		Channels   int    `json:"channels"`
	} `json:"audio"`
	Diarization, Redaction bool
	Keyterms               []string
}

func (h *STT) Stream(w http.ResponseWriter, r *http.Request) {
	principal, ok := authmw.Principal(r)
	if !ok {
		writeError(w, r, 401, "unauthorized", "Authentication is required.")
		return
	}
	client, err := websocket.Accept(w, r, &websocket.AcceptOptions{CompressionMode: websocket.CompressionDisabled})
	if err != nil {
		return
	}
	defer client.CloseNow()
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Minute)
	defer cancel()
	startCtx, cancelStart := context.WithTimeout(ctx, 10*time.Second)
	kind, data, err := client.Read(startCtx)
	cancelStart()
	if err != nil || kind != websocket.MessageText {
		client.Close(websocket.StatusPolicyViolation, "start frame required")
		return
	}
	var start sttStart
	if json.Unmarshal(data, &start) != nil || start.Type != "start" || start.Audio.Encoding != "pcm_s16le" || start.Audio.SampleRate != 16000 || start.Audio.Channels != 1 {
		client.Close(websocket.StatusPolicyViolation, "invalid start frame")
		return
	}
	if start.Provider == "" {
		start.Provider = "deepgram"
	}
	if start.Provider == "deepgram" && start.Model == "" {
		start.Model = h.DefaultModel
	}
	requestID := w.Header().Get("X-Request-ID")
	if start.Provider != "deepgram" {
		if start.Provider != "openai" && start.Provider != "elevenlabs" && start.Provider != "gemini" {
			client.Close(websocket.StatusPolicyViolation, "unsupported provider")
			return
		}
		h.bufferedBifrost(ctx, client, principal.UserID, principal.SessionID, requestID, start)
		return
	}
	openCtx, cancelOpen := context.WithTimeout(ctx, 10*time.Second)
	upstream, err := h.Deepgram.Open(openCtx, start.Model, start.Language, start.Diarization, start.Redaction, start.Keyterms)
	cancelOpen()
	if err != nil {
		writeWSJSON(ctx, client, map[string]any{"type": "error", "error": map[string]string{"code": "provider_unavailable", "message": "Transcription provider is unavailable."}})
		client.Close(websocket.StatusInternalError, "provider unavailable")
		return
	}
	defer upstream.CloseNow()
	started := time.Now()
	var bytesIn, events atomic.Int64
	var inputEnded atomic.Bool
	record := inference.UsageRecord{ID: uuid.New(), UserID: principal.UserID, SessionID: principal.SessionID, ThreadID: start.ThreadID, RequestID: requestID, Capability: "stt", Path: "direct", Provider: "deepgram", ModelRequested: start.Model, ModelResolved: start.Model, Status: "error", CostSource: "local", AudioChannels: 1, CreatedAt: started.UTC()}
	defer func() {
		record.BytesIn = bytesIn.Load()
		record.EventCount = events.Load()
		record.TotalMS = time.Since(started).Milliseconds()
		cost, processed, billable, ms, e := inference.CalculateDeepgramCost(record.BytesIn, 16000, 1, h.Pricing.DeepgramFor(start.Model), inference.DeepgramFeatures{Diarization: start.Diarization, Redaction: start.Redaction, Keyterm: len(start.Keyterms) > 0})
		if e == nil {
			applyDirectCost(&record, cost)
			record.ProcessedAudioSeconds = processed
			record.BillableAudioSeconds = billable
			record.AudioInputMS = ms
		}
		if h.Recorder != nil {
			h.Recorder.Record(record)
		}
	}()
	results := make(chan error, 2)
	go func() {
		for {
			readCtx, cancelRead := context.WithTimeout(ctx, 30*time.Second)
			typ, p, e := client.Read(readCtx)
			cancelRead()
			if e != nil {
				results <- e
				return
			}
			if typ == websocket.MessageBinary {
				bytesIn.Add(int64(len(p)))
				if e = upstream.Write(ctx, websocket.MessageBinary, p); e != nil {
					results <- e
					return
				}
				continue
			}
			var control struct {
				Type string `json:"type"`
			}
			if json.Unmarshal(p, &control) != nil || control.Type != "input_end" {
				results <- errors.New("invalid STT control frame")
				return
			}
			inputEnded.Store(true)
			e = upstream.Write(ctx, websocket.MessageText, []byte(`{"type":"Finalize"}`))
			if e != nil {
				results <- e
				return
			}
			<-ctx.Done()
			results <- ctx.Err()
			return
		}
	}()
	go func() {
		for {
			readCtx, cancelRead := context.WithTimeout(ctx, 30*time.Second)
			_, p, e := upstream.Read(readCtx)
			cancelRead()
			if e != nil {
				results <- e
				return
			}
			tr, ok := inference.ParseDeepgramTranscript(p)
			if !ok {
				continue
			}
			if e = writeWSJSON(ctx, client, map[string]any{"type": "transcript", "text": tr.Text, "final": tr.Final, "confidence": tr.Confidence}); e != nil {
				results <- e
				return
			}
			events.Add(1)
			if tr.Final && inputEnded.Load() {
				_ = writeWSJSON(ctx, client, map[string]string{"type": "done", "request_id": requestID})
				results <- nil
				return
			}
		}
	}()
	err = <-results
	if err == nil {
		record.Status = "ok"
		client.Close(websocket.StatusNormalClosure, "")
		return
	}
	if errors.Is(r.Context().Err(), context.Canceled) || websocket.CloseStatus(err) != -1 {
		record.Status = "canceled"
		record.ErrorCode = "canceled"
	} else {
		record.ErrorCode = "provider_error"
	}
	cancel()
}

func (h *STT) bufferedBifrost(ctx context.Context, client *websocket.Conn, userID, sessionID uuid.UUID, requestID string, start sttStart) {
	started := time.Now()
	record := inference.UsageRecord{ID: uuid.New(), UserID: userID, SessionID: sessionID, ThreadID: start.ThreadID, RequestID: requestID, BifrostRequestID: requestID, Capability: "stt", Path: "bifrost", Provider: start.Provider, ModelRequested: start.Model, Status: "error", CostSource: "bifrost", CostAccuracy: "unknown", CostStatus: "pending", AudioChannels: 1, CreatedAt: started.UTC()}
	defer func() {
		record.TotalMS = time.Since(started).Milliseconds()
		if h.Recorder != nil {
			h.Recorder.Record(record)
		}
	}()
	const maxAudio = 32 << 20
	pcm := make([]byte, 0, 256<<10)
	for {
		readCtx, cancelRead := context.WithTimeout(ctx, 30*time.Second)
		typ, p, err := client.Read(readCtx)
		cancelRead()
		if err != nil {
			record.Status = "canceled"
			record.ErrorCode = "canceled"
			return
		}
		if typ == websocket.MessageBinary {
			if len(pcm)+len(p) > maxAudio {
				record.ErrorCode = "limit_exceeded"
				_ = writeWSJSON(ctx, client, map[string]any{"type": "error", "error": map[string]string{"code": "limit_exceeded", "message": "Audio input is too large."}})
				return
			}
			pcm = append(pcm, p...)
			continue
		}
		var control struct {
			Type string `json:"type"`
		}
		if json.Unmarshal(p, &control) == nil && control.Type == "input_end" {
			break
		}
	}
	record.BytesIn = int64(len(pcm))
	record.AudioInputMS = record.BytesIn * 1000 / (16000 * 2)
	model := start.Model
	if model == "" {
		model = "gpt-4o-mini-transcribe"
	}
	opened := time.Now()
	text, err := h.Bifrost.TranscribePCM(ctx, userID.String(), requestID, start.Provider, model, start.Language, pcm)
	record.OpenMS = time.Since(opened).Milliseconds()
	for i := range pcm {
		pcm[i] = 0
	}
	if err != nil {
		record.ErrorCode = "provider_error"
		_ = writeWSJSON(ctx, client, map[string]any{"type": "error", "error": map[string]string{"code": "provider_error", "message": "Transcription failed."}})
		return
	}
	record.Status = "ok"
	record.ModelResolved = model
	record.EventCount = 1
	_ = writeWSJSON(ctx, client, map[string]any{"type": "transcript", "text": text, "final": true})
	_ = writeWSJSON(ctx, client, map[string]string{"type": "done", "request_id": requestID})
	client.Close(websocket.StatusNormalClosure, "")
}

func writeWSJSON(ctx context.Context, c *websocket.Conn, v any) error {
	b, e := json.Marshal(v)
	if e != nil {
		return e
	}
	return c.Write(ctx, websocket.MessageText, b)
}
