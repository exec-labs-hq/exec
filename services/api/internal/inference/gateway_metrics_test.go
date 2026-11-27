package inference_test

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/exec/api/internal/inference"
	"github.com/exec/api/internal/inference/inferencetest"
	"github.com/exec/api/internal/metrics"
)

// metricsGateway is a gateway over one provider named "alpha" that records into a real registry.
func metricsGateway(t *testing.T, ledger inference.Ledger, store inference.IdempotencyStore, provider *inferencetest.Provider) (*inference.Gateway, *metrics.Registry) {
	t.Helper()
	registry, err := inference.NewRegistry(inference.Provider{Name: "alpha", Chat: provider, Decide: provider})
	if err != nil {
		t.Fatal(err)
	}
	recorder := metrics.New(slog.New(slog.NewTextHandler(io.Discard, nil)))
	gateway, err := inference.NewGateway(inference.GatewayConfig{
		Registry: registry, Ledger: ledger, Idempotency: store, Metrics: recorder,
		Policy: inference.Policy{DefaultProvider: "alpha",
			Aliases: map[string]string{"decide": "alpha:typesafe/jev-1.13"}, Allowed: []string{"alpha:*"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(gateway.Stop)
	return gateway, recorder
}

func exposition(t *testing.T, registry *metrics.Registry) string {
	t.Helper()
	recorder := httptest.NewRecorder()
	registry.Handler().ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/metrics", nil))
	return recorder.Body.String()
}

func wantLine(t *testing.T, text, line string) {
	t.Helper()
	if !strings.Contains(text, line+"\n") {
		t.Errorf("missing %q in:\n%s", line, text)
	}
}

func TestSettledCallRecordsCountDurationTokensAndSpend(t *testing.T) {
	provider := &inferencetest.Provider{ChatFunc: func(context.Context, inference.ChatRequest) (inference.ChatResponse, error) {
		return inference.ChatResponse{ID: "gen-1", Model: "m", Usage: tokens(10, 5, "0.002")}, nil
	}}
	gateway, recorder := metricsGateway(t, &inferencetest.Ledger{}, nil, provider)
	if _, err := gateway.Chat(context.Background(), owner, inference.ChatRequest{Model: "alpha:fast", Messages: hello}); err != nil {
		t.Fatal(err)
	}
	text := exposition(t, recorder)
	wantLine(t, text, `exec_api_inference_calls_total{cost_state="reported",operation="completion",provider="other",status="ok"} 1`)
	wantLine(t, text, `exec_api_inference_tokens_total{meter="input",model="alpha:fast"} 10`)
	wantLine(t, text, `exec_api_inference_tokens_total{meter="output",model="alpha:fast"} 5`)
	wantLine(t, text, `exec_api_inference_cost_usd_total{model="alpha:fast",operation="completion"} 0.002`)
	wantLine(t, text, `exec_api_inference_duration_seconds_count{operation="completion",status="ok"} 1`)
}

func TestFailedCallIsCountedButNeverPriced(t *testing.T) {
	provider := &inferencetest.Provider{ChatFunc: func(context.Context, inference.ChatRequest) (inference.ChatResponse, error) {
		return inference.ChatResponse{}, &inference.Error{Kind: inference.KindUpstreamFailure, Status: 500}
	}}
	gateway, recorder := metricsGateway(t, &inferencetest.Ledger{}, nil, provider)
	if _, err := gateway.Chat(context.Background(), owner, inference.ChatRequest{Model: "alpha:fast", Messages: hello}); err == nil {
		t.Fatal("want an error")
	}
	text := exposition(t, recorder)
	wantLine(t, text, `exec_api_inference_calls_total{cost_state="unknown",operation="completion",provider="other",status="error"} 1`)
	if strings.Contains(text, "exec_api_inference_cost_usd_total") {
		t.Fatalf("an unknown cost must never become spend:\n%s", text)
	}
}

func TestRefusalsAreCountedByReason(t *testing.T) {
	for reason, beginErr := range map[string]error{
		"rate_limited":         &inference.Error{Kind: inference.KindRateLimited},
		"quota_exceeded":       &inference.Error{Kind: inference.KindQuotaExceeded},
		"metering_unavailable": errors.New("database down"),
	} {
		gateway, recorder := metricsGateway(t, &inferencetest.Ledger{BeginErr: beginErr}, nil, &inferencetest.Provider{})
		_, _ = gateway.Chat(context.Background(), owner, inference.ChatRequest{Model: "alpha:fast", Messages: hello})
		wantLine(t, exposition(t, recorder), `exec_api_inference_refusals_total{reason="`+reason+`"} 1`)
	}
}

func TestStoppedGatewayRefusalIsCounted(t *testing.T) {
	gateway, recorder := metricsGateway(t, &inferencetest.Ledger{}, nil, &inferencetest.Provider{})
	gateway.Stop()
	_, _ = gateway.Chat(context.Background(), owner, inference.ChatRequest{Model: "alpha:fast", Messages: hello})
	wantLine(t, exposition(t, recorder), `exec_api_inference_refusals_total{reason="stopping"} 1`)
}

func TestKeyedRetriesAreCountedByOutcome(t *testing.T) {
	p := newPurchaser(nil)
	registry, err := inference.NewRegistry(inference.Provider{Name: "alpha", Decide: p})
	if err != nil {
		t.Fatal(err)
	}
	recorder := metrics.New(slog.New(slog.NewTextHandler(io.Discard, nil)))
	gateway, err := inference.NewGateway(inference.GatewayConfig{
		Registry: registry, Ledger: &inferencetest.Ledger{}, Idempotency: &inferencetest.IdempotencyStore{}, Metrics: recorder,
		Policy: inference.Policy{DefaultProvider: "alpha",
			Aliases: map[string]string{"decide": "alpha:typesafe/jev-1.13"}, Allowed: []string{"alpha:typesafe/*"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(gateway.Stop)
	for range 2 {
		if _, _, err := gateway.DecideOnce(context.Background(), owner, key, decision("decide")); err != nil {
			t.Fatal(err)
		}
	}
	// The same key with a different request is a reuse, and buys nothing.
	other := decision("decide")
	other.State = inference.Text("another state")
	_, _, _ = gateway.DecideOnce(context.Background(), owner, key, other)
	text := exposition(t, recorder)
	wantLine(t, text, `exec_api_inference_idempotency_total{outcome="replayed"} 1`)
	wantLine(t, text, `exec_api_inference_idempotency_total{outcome="key_reuse"} 1`)
	wantLine(t, text, `exec_api_inference_calls_total{cost_state="unknown",operation="decision",provider="other",status="ok"} 1`)
}
