package http

import (
	"encoding/json"
	nethttp "net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/exec/api/internal/observability"
	"github.com/go-chi/chi/v5"
)

func TestRecoverPanicsReturnsSafeCorrelatedError(t *testing.T) {
	handler := requestID(recoverPanics(nil)(nethttp.HandlerFunc(func(nethttp.ResponseWriter, *nethttp.Request) {
		panic("secret internal detail")
	})))
	request := httptest.NewRequest(nethttp.MethodGet, "/panic", nil)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != nethttp.StatusInternalServerError {
		t.Fatalf("status = %d", response.Code)
	}
	var body struct {
		Error struct {
			Code      string `json:"code"`
			Message   string `json:"message"`
			RequestID string `json:"request_id"`
			Retryable bool   `json:"retryable"`
		} `json:"error"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.Error.Code != "internal" || body.Error.Message != "The request could not be completed." {
		t.Fatalf("unsafe response: %+v", body.Error)
	}
	if body.Error.RequestID == "" || body.Error.Retryable {
		t.Fatalf("missing correlation or wrong retryability: %+v", body.Error)
	}
}

func TestRecoverPanicsRecordsUnauthenticatedRouteWithoutRawPath(t *testing.T) {
	directory := t.TempDir()
	diagnostics := observability.New(observability.Config{Directory: directory})
	router := chi.NewRouter()
	router.Use(requestID)
	router.Use(diagnostics.HTTP)
	router.Use(recoverPanics(diagnostics))
	router.Get("/health", func(nethttp.ResponseWriter, *nethttp.Request) {
		panic("provider secret /Users/alice/private")
	})
	response := httptest.NewRecorder()
	router.ServeHTTP(response, httptest.NewRequest(nethttp.MethodGet, "/health?token=secret", nil))
	diagnostics.Close()

	paths, err := filepath.Glob(filepath.Join(directory, "*.jsonl"))
	if err != nil || len(paths) != 1 {
		t.Fatalf("diagnostic segment = %v, err = %v", paths, err)
	}
	record, err := os.ReadFile(paths[0])
	if err != nil {
		t.Fatal(err)
	}
	text := string(record)
	if !strings.Contains(text, `"kind":"api.panic"`) || !strings.Contains(text, `"route":"/health"`) {
		t.Fatalf("missing recovered panic record: %s", text)
	}
	if strings.Contains(text, "token=secret") || strings.Contains(text, "provider secret") || strings.Contains(text, "/Users/alice/private") {
		t.Fatalf("unsafe panic detail persisted: %s", text)
	}
}

func TestRecoverPanicsDoesNotCorruptStartedStream(t *testing.T) {
	handler := requestID(recoverPanics(nil)(nethttp.HandlerFunc(func(w nethttp.ResponseWriter, _ *nethttp.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		w.WriteHeader(nethttp.StatusOK)
		_, _ = w.Write([]byte("data: ready\n\n"))
		panic("provider secret")
	})))
	request := httptest.NewRequest(nethttp.MethodGet, "/stream", nil)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != nethttp.StatusOK {
		t.Fatalf("status = %d", response.Code)
	}
	if response.Body.String() != "data: ready\n\n" {
		t.Fatalf("stream was corrupted: %q", response.Body.String())
	}
}
