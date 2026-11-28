package handlers

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"

	authmw "github.com/exec/api/internal/http/middleware"
	"github.com/exec/api/internal/usage"
)

type Usage struct{ Repository *usage.Repository }

const (
	maxUsageEvents = 100
	// 9999-12-31T23:59:59.999Z is far beyond any real offline event and safely
	// within PostgreSQL's timestamptz range. Larger values poison a whole batch.
	maxUsageCreatedAtUnixMS = 253402300799999
)

type usageEventsRequest struct {
	Events []usage.RealtimeEvent `json:"events"`
}

func (h *Usage) Record(w http.ResponseWriter, r *http.Request) {
	userID, ok := authmw.ClerkUserID(r)
	if !ok {
		writeError(w, r, http.StatusUnauthorized, "unauthorized", "Authentication is required.")
		return
	}
	var request usageEventsRequest
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256<<10))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&request); err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_request", "Usage data is invalid.")
		return
	}
	if err := decoder.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		writeError(w, r, http.StatusBadRequest, "invalid_request", "Usage data is invalid.")
		return
	}
	if len(request.Events) == 0 || len(request.Events) > maxUsageEvents {
		writeError(w, r, http.StatusBadRequest, "invalid_request", "Usage data is invalid.")
		return
	}
	for _, event := range request.Events {
		if !validRealtimeUsageEvent(event) {
			writeError(w, r, http.StatusBadRequest, "invalid_request", "Usage data is invalid.")
			return
		}
	}
	if err := h.Repository.RecordRealtime(r.Context(), userID, request.Events); err != nil {
		writeFault(w, r, http.StatusServiceUnavailable, "usage_unavailable", "Usage could not be saved right now.", err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func validRealtimeUsageEvent(event usage.RealtimeEvent) bool {
	return len(strings.TrimSpace(event.RequestID)) >= 1 && len(event.RequestID) <= 255 &&
		len(strings.TrimSpace(event.Provider)) >= 1 && len(event.Provider) <= 100 &&
		len(event.ModelRequested) <= 255 && len(event.ModelResolved) <= 255 &&
		event.InputTokens >= 0 && event.OutputTokens >= 0 && event.CachedReadTokens >= 0 &&
		event.AudioInputTokens >= 0 && event.AudioOutputTokens >= 0 && event.TotalTokens >= 0 &&
		event.AudioInputMS >= 0 && event.AudioOutputMS >= 0 &&
		event.CreatedAt > 0 && event.CreatedAt <= maxUsageCreatedAtUnixMS &&
		validNonnegativeDecimal(event.TotalCostUSD) &&
		storableText(event.RequestID) && storableText(event.Provider) &&
		storableText(event.ModelRequested) && storableText(event.ModelResolved)
}

// storableText rejects text Postgres cannot store (NUL bytes, invalid UTF-8).
// Refusing it here makes a bad event a 400 the outbox can set aside, instead of
// a database error that fails the same batch on every retry.
func storableText(value string) bool {
	return utf8.ValidString(value) && !strings.ContainsRune(value, 0)
}

func validNonnegativeDecimal(value string) bool {
	if value == "" || strings.HasPrefix(value, "-") || len(value) > 32 {
		return false
	}
	seenDigit := false
	seenDot := false
	for _, character := range value {
		switch {
		case character >= '0' && character <= '9':
			seenDigit = true
		case character == '.' && !seenDot:
			seenDot = true
		default:
			return false
		}
	}
	return seenDigit
}

func (h *Usage) Get(w http.ResponseWriter, r *http.Request) {
	userID, ok := authmw.ClerkUserID(r)
	if !ok {
		writeError(w, r, 401, "unauthorized", "Authentication is required.")
		return
	}
	from, to, threadID, ok := usageRange(w, r)
	if !ok {
		return
	}
	summary, err := h.Repository.Summary(r.Context(), userID, from, to, r.URL.Query().Get("group_by"), threadID)
	if errors.Is(err, usage.ErrInvalidQuery) {
		writeError(w, r, http.StatusBadRequest, "invalid_request", "Usage query is invalid.")
		return
	}
	if err != nil {
		writeFault(w, r, http.StatusServiceUnavailable, "usage_unavailable", "Usage could not be read right now.", err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"usage": summary})
}

// usageRange parses the shared bounded time window and optional thread filter.
func usageRange(w http.ResponseWriter, r *http.Request) (time.Time, time.Time, *uuid.UUID, bool) {
	to := time.Now().UTC()
	from := to.Add(-30 * 24 * time.Hour)
	var err error
	if raw := r.URL.Query().Get("to"); raw != "" {
		if to, err = time.Parse(time.RFC3339, raw); err != nil {
			writeError(w, r, http.StatusBadRequest, "invalid_request", "Usage time range is invalid.")
			return time.Time{}, time.Time{}, nil, false
		}
	}
	if raw := r.URL.Query().Get("from"); raw != "" {
		if from, err = time.Parse(time.RFC3339, raw); err != nil {
			writeError(w, r, http.StatusBadRequest, "invalid_request", "Usage time range is invalid.")
			return time.Time{}, time.Time{}, nil, false
		}
	}
	var threadID *uuid.UUID
	if raw := r.URL.Query().Get("thread_id"); raw != "" {
		parsed, parseErr := uuid.Parse(raw)
		if parseErr != nil {
			writeError(w, r, http.StatusBadRequest, "invalid_request", "Usage thread identifier is invalid.")
			return time.Time{}, time.Time{}, nil, false
		}
		threadID = &parsed
	}
	return from, to, threadID, true
}
