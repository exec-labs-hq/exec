package http

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"testing"

	"github.com/exec/api/internal/inference"
	"github.com/exec/api/internal/inference/inferencetest"
)

func TestChatStreamServerSentEvents(t *testing.T) {
	fixture := newInferenceFixture(t, testAuthentication)
	fixture.provider.StreamFunc = func(context.Context, inference.ChatRequest) (inference.ChatStream, error) {
		return &inferencetest.Stream{Chunks: []inference.ChatChunk{{ID: "gen-3", Delta: "Hel"}, {Delta: "lo"},
			{Usage: &inference.Usage{Meters: []inference.Meter{{Name: inference.MeterInputTokens, Unit: inference.UnitToken, Quantity: 3}}}}}}, nil
	}
	response := fixture.do(http.MethodPost, "/v1/inference/chat", `{"model":"fast","stream":true,"messages":[{"role":"user","content":"hi"}]}`)
	body := response.Body.String()
	if response.Code != http.StatusOK || response.Header().Get("Content-Type") != "text/event-stream" {
		t.Fatalf("stream = %d %q", response.Code, response.Header().Get("Content-Type"))
	}
	if strings.Count(body, "event: chunk\n") != 3 || !strings.HasSuffix(body, "event: done\ndata: {}\n\n") {
		t.Fatalf("events = %q", body)
	}
	if entries := fixture.ledger.Entries(); len(entries) != 1 || entries[0].Outcome.Status != inference.OutcomeOK {
		t.Fatalf("stream not settled exactly once: %+v", entries)
	}

	fixture.provider.StreamFunc = func(context.Context, inference.ChatRequest) (inference.ChatStream, error) {
		return &inferencetest.Stream{Chunks: []inference.ChatChunk{{Delta: "a"}},
			Err: &inference.Error{Kind: inference.KindUpstreamFailure, Upstream: upstreamLeak}}, nil
	}
	failed := fixture.do(http.MethodPost, "/v1/inference/chat", `{"model":"fast","stream":true,"messages":[{"role":"user","content":"hi"}]}`).Body.String()
	if !strings.Contains(failed, "event: error\n") || !strings.Contains(failed, `"retryable":true`) || strings.Contains(failed, upstreamLeak) {
		t.Fatalf("mid-stream failure events = %q", failed)
	}

	fixture.provider.StreamFunc = func(context.Context, inference.ChatRequest) (inference.ChatStream, error) {
		return nil, &inference.Error{Kind: inference.KindRateLimited}
	}
	if refused := fixture.do(http.MethodPost, "/v1/inference/chat", `{"model":"fast","stream":true,"messages":[{"role":"user","content":"hi"}]}`); refused.Code != http.StatusTooManyRequests {
		t.Fatalf("a stream that cannot start must be an ordinary error response, got %d", refused.Code)
	}
}

func TestLedgerOutageRefusesInferenceOverHTTP(t *testing.T) {
	fixture := newInferenceFixture(t, testAuthentication)
	fixture.ledger.BeginErr = errors.New("database down")
	called := false
	fixture.provider.DecideFunc = func(context.Context, inference.DecisionRequest) (inference.DecisionResponse, error) {
		called = true
		return inference.DecisionResponse{}, nil
	}
	response := fixture.do(http.MethodPost, "/v1/inference/decisions", decisionBody)
	if response.Code != http.StatusServiceUnavailable || !strings.Contains(response.Body.String(), `"retryable":true`) {
		t.Fatalf("ledger outage = %d %s, want a retryable 503", response.Code, response.Body.String())
	}
	if called {
		t.Fatal("the provider was paid while the ledger could not record the call")
	}
}
