package http

import (
	"encoding/json"
	nethttp "net/http"
	"net/http/httptest"
	"testing"
)

func TestRecoverPanicsReturnsSafeCorrelatedError(t *testing.T) {
	handler := requestID(recoverPanics(nethttp.HandlerFunc(func(nethttp.ResponseWriter, *nethttp.Request) {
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

func TestRecoverPanicsDoesNotCorruptStartedStream(t *testing.T) {
	handler := requestID(recoverPanics(nethttp.HandlerFunc(func(w nethttp.ResponseWriter, _ *nethttp.Request) {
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
