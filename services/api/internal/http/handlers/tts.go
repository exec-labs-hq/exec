package handlers

import (
	"context"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	authmw "github.com/exec/api/internal/http/middleware"
	"github.com/exec/api/internal/inference"
)

type TTS struct {
	Bifrost              *inference.Client
	Cartesia             *inference.Cartesia
	Recorder             inference.Recorder
	Pricing              *inference.PricingCatalog
	DefaultCartesiaModel string
}

func (h *TTS) Stream(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Minute)
	defer cancel()
	r = r.WithContext(ctx)
	principal, ok := authmw.Principal(r)
	if !ok {
		writeError(w, r, 401, "unauthorized", "Authentication is required.")
		return
	}
	var in inference.TTSRequest
	if err := decodeCompletionRequest(w, r, &in); err != nil || strings.TrimSpace(in.Text) == "" || utf8.RuneCountInString(in.Text) > 65536 {
		writeError(w, r, 400, "invalid_request", "Speech request is invalid.")
		return
	}
	if in.Provider == "" {
		in.Provider = "cartesia"
	}
	if in.Provider == "cartesia" && in.Model == "" {
		in.Model = h.DefaultCartesiaModel
	}
	requestID := w.Header().Get("X-Request-ID")
	started := time.Now()
	record := inference.UsageRecord{ID: uuid.New(), UserID: principal.UserID, SessionID: principal.SessionID, ThreadID: in.ThreadID, RequestID: requestID, Capability: "tts", Provider: in.Provider, ModelRequested: in.Model, Status: "error", Characters: int64(utf8.RuneCountInString(in.Text)), AudioChannels: 1, CreatedAt: started.UTC()}
	defer func() {
		record.TotalMS = time.Since(started).Milliseconds()
		if h.Recorder != nil {
			h.Recorder.Record(record)
		}
	}()
	var body io.ReadCloser
	format := "mp3"
	if in.Provider == "cartesia" {
		record.Path = "direct"
		record.CostSource = "local"
		format = "pcm16k"
		cost, err := inference.CalculateCartesiaCost(record.Characters, h.Pricing.CartesiaFor(in.Model))
		if err != nil {
			record.ErrorCode = "pricing_error"
			writeError(w, r, 500, "internal", "Speech pricing is invalid.")
			return
		}
		applyDirectCost(&record, cost)
		opened := time.Now()
		resp, err := h.Cartesia.Open(r.Context(), in)
		record.OpenMS = time.Since(opened).Milliseconds()
		if err != nil {
			record.ErrorCode = "provider_unavailable"
			writeError(w, r, 502, "provider_unavailable", "Speech provider is unavailable.")
			return
		}
		body = resp.Body
		defer body.Close()
		w.Header().Set("Content-Type", "audio/L16")
		w.Header().Set("X-Exec-Audio-Format", format)
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(200)
		first := true
		bytesOut, err := inference.ParseCartesiaStream(body, func(chunk []byte) error {
			if first {
				record.FirstByteMS = time.Since(started).Milliseconds()
				first = false
			}
			n, e := w.Write(chunk)
			record.EventCount++
			record.BytesOut += int64(n)
			return e
		})
		_ = bytesOut
		if err != nil {
			if errors.Is(r.Context().Err(), context.Canceled) {
				record.Status = "canceled"
				record.ErrorCode = "canceled"
			} else {
				record.ErrorCode = "provider_error"
			}
			return
		}
		record.AudioOutputMS = record.BytesOut * 1000 / (16000 * 2)
		record.Status = "ok"
		return
	}
	if in.Provider != "openai" && in.Provider != "elevenlabs" {
		writeError(w, r, 422, "unsupported_model", "Speech provider is not supported.")
		return
	}
	record.Path = "bifrost"
	record.CostSource = "bifrost"
	record.CostAccuracy = "unknown"
	record.CostStatus = "pending"
	opened := time.Now()
	resp, err := h.Bifrost.OpenSpeech(r.Context(), principal.UserID.String(), requestID, in)
	record.OpenMS = time.Since(opened).Milliseconds()
	if err != nil {
		record.ErrorCode = "provider_unavailable"
		writeError(w, r, 502, "provider_unavailable", "Speech provider is unavailable.")
		return
	}
	defer resp.Body.Close()
	if in.Format != "" {
		format = in.Format
	}
	w.Header().Set("Content-Type", resp.Header.Get("Content-Type"))
	w.Header().Set("X-Exec-Audio-Format", format)
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(200)
	buf := make([]byte, 32<<10)
	first := true
	for {
		n, e := resp.Body.Read(buf)
		if n > 0 {
			if first {
				record.FirstByteMS = time.Since(started).Milliseconds()
				first = false
			}
			wn, we := w.Write(buf[:n])
			record.BytesOut += int64(wn)
			record.EventCount++
			if we != nil {
				e = we
			}
		}
		if e == io.EOF {
			record.Status = "ok"
			return
		}
		if e != nil {
			if errors.Is(r.Context().Err(), context.Canceled) {
				record.Status = "canceled"
				record.ErrorCode = "canceled"
			} else {
				record.ErrorCode = "provider_error"
			}
			return
		}
	}
}

func applyDirectCost(r *inference.UsageRecord, c inference.DirectCost) {
	r.PricingProfile = c.Profile
	r.PricingVersion = c.Version
	r.PricingEffectiveAt = &c.EffectiveAt
	r.BillingUnit = c.BillingUnit
	r.BillableQuantity = c.Quantity
	r.UnitRateUSD = c.UnitRateUSD
	r.PricingFeatures = c.Features
	r.TotalCostUSD = c.TotalUSD
	r.ProviderCredits = c.ProviderCredits
	r.CostAccuracy = c.Accuracy
	r.CostStatus = c.Status
}
