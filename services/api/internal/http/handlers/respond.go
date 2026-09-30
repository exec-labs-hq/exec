package handlers

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
)

type apiError struct {
	Error struct {
		Code      string         `json:"code"`
		Message   string         `json:"message"`
		RequestID string         `json:"request_id"`
		Retryable bool           `json:"retryable"`
		Action    map[string]any `json:"action,omitempty"`
	} `json:"error"`
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
func writeError(w http.ResponseWriter, r *http.Request, status int, code, msg string) {
	writeErrorRetryable(w, status, code, msg, status == http.StatusTooManyRequests || status >= 500)
}

// writeErrorRetryable is writeError for callers that know retryability better
// than the status does, for example a 503 that retrying cannot fix.
func writeErrorRetryable(w http.ResponseWriter, status int, code, msg string, retryable bool) {
	writeJSON(w, status, newAPIError(w, code, msg, retryable))
}

func newAPIError(w http.ResponseWriter, code, msg string, retryable bool) apiError {
	var e apiError
	e.Error.Code = code
	e.Error.Message = msg
	e.Error.RequestID = w.Header().Get("X-Request-ID")
	e.Error.Retryable = retryable
	if retryable {
		e.Error.Action = map[string]any{"kind": "retry", "label": "Try again"}
	}
	return e
}

// defaultRequestBytes bounds an ordinary request body. Endpoints that legitimately
// carry more, because the domain allows a long objective, pass their own bound
// to decodeJSONLimit.
const defaultRequestBytes = 16 << 10

// errRequestTooLarge distinguishes "more than this endpoint can carry" from "not
// valid JSON", which are the same error to a decoder and completely different
// problems to a person.
var errRequestTooLarge = errors.New("request too large")

func decodeJSON(w http.ResponseWriter, r *http.Request, dst any) error {
	return decodeJSONLimit(w, r, dst, defaultRequestBytes)
}

// decodeJSONLimit is the one JSON entry point: it requires the JSON content
// type, bounds the body, refuses unknown fields so a typo is reported instead of
// silently dropped, and refuses trailing content so one request cannot smuggle a
// second document past validation.
func decodeJSONLimit(w http.ResponseWriter, r *http.Request, dst any, limit int64) error {
	if !strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") {
		return errors.New("content type")
	}
	r.Body = http.MaxBytesReader(w, r.Body, limit)
	d := json.NewDecoder(r.Body)
	d.DisallowUnknownFields()
	if err := d.Decode(dst); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			return errRequestTooLarge
		}
		return err
	}
	var trailing any
	if err := d.Decode(&trailing); !errors.Is(err, io.EOF) {
		return errors.New("trailing json")
	}
	return nil
}
