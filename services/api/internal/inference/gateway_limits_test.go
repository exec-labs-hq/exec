package inference_test

import (
	"context"
	"testing"
	"time"

	"github.com/exec/api/internal/inference"
	"github.com/exec/api/internal/inference/inferencetest"
)

func limitedGateway(t *testing.T, ledger inference.Ledger, limits inference.Limits, maxOutput int64,
	provider *inferencetest.Provider) *inference.Gateway {
	t.Helper()
	registry, err := inference.NewRegistry(inference.Provider{Name: "alpha", Chat: provider, Decide: provider})
	if err != nil {
		t.Fatal(err)
	}
	gateway, err := inference.NewGateway(inference.GatewayConfig{
		Registry: registry, Ledger: ledger, Limits: limits,
		Policy: inference.Policy{DefaultProvider: "alpha", Allowed: []string{"alpha:*"}, MaxOutputTokens: maxOutput},
	})
	if err != nil {
		t.Fatal(err)
	}
	return gateway
}

// A limit refusal from the ledger reaches the caller as itself, not as a
// ledger outage, and the provider is never called.
func TestLimitRefusalsPassThroughWithoutCallingTheProvider(t *testing.T) {
	for _, kind := range []inference.Kind{inference.KindRateLimited, inference.KindQuotaExceeded} {
		called := false
		provider := &inferencetest.Provider{ChatFunc: func(context.Context, inference.ChatRequest) (inference.ChatResponse, error) {
			called = true
			return inference.ChatResponse{}, nil
		}}
		ledger := &inferencetest.Ledger{BeginErr: &inference.Error{Kind: kind, RetryAfter: 7 * time.Second}}
		gateway := limitedGateway(t, ledger, inference.Limits{MaxConcurrent: 1}, 0, provider)
		_, err := gateway.Chat(context.Background(), owner, inference.ChatRequest{Model: "alpha:m", Messages: hello})
		if typed := inference.AsError(err); typed.Kind != kind || typed.RetryAfter != 7*time.Second || called {
			t.Fatalf("%s: error = %+v, provider called = %v", kind, typed, called)
		}
	}
}

func TestLimitsAndOutputCapReachTheirEnforcers(t *testing.T) {
	provider := &inferencetest.Provider{ChatFunc: func(context.Context, inference.ChatRequest) (inference.ChatResponse, error) {
		return inference.ChatResponse{ID: "gen-1"}, nil
	}}
	ledger := &inferencetest.Ledger{}
	limits := inference.Limits{MaxConcurrent: 2, MaxPerMinute: 10, DailyBudgetUSD: "5"}
	gateway := limitedGateway(t, ledger, limits, 4096, provider)
	for _, requested := range []*int64{nil, ptr(int64(100_000)), ptr(int64(50))} {
		if _, err := gateway.Chat(context.Background(), owner, inference.ChatRequest{Model: "alpha:m", Messages: hello,
			MaxTokens: requested}); err != nil {
			t.Fatal(err)
		}
		want := int64(4096)
		if requested != nil && *requested < want {
			want = *requested
		}
		if got := provider.LastChat().MaxTokens; got == nil || *got != want {
			t.Fatalf("max_tokens %v sent as %v, want %d", requested, got, want)
		}
	}
	if entry := ledger.Entries()[0]; entry.Limits != limits {
		t.Fatalf("ledger entry limits = %+v, want %+v", entry.Limits, limits)
	}
}

// Stop cancels calls in flight; each still settles, as canceled with an
// unknown cost, and new calls are refused before any ledger entry.
func TestStopDrainsInFlightCallsAndSettlesThem(t *testing.T) {
	started := make(chan struct{})
	provider := &inferencetest.Provider{ChatFunc: func(ctx context.Context, _ inference.ChatRequest) (inference.ChatResponse, error) {
		close(started)
		<-ctx.Done()
		return inference.ChatResponse{}, ctx.Err()
	}}
	ledger := &inferencetest.Ledger{}
	gateway := limitedGateway(t, ledger, inference.Limits{}, 0, provider)
	result := make(chan error, 1)
	go func() {
		_, err := gateway.Chat(context.Background(), owner, inference.ChatRequest{Model: "alpha:m", Messages: hello})
		result <- err
	}()
	<-started
	gateway.Stop()
	if err := <-result; inference.AsError(err).Kind != inference.KindCanceled {
		t.Fatalf("in-flight call = %v, want canceled", err)
	}
	if o := onlyEntry(t, ledger).Outcome; o.Status != inference.OutcomeCanceled || o.Cost != inference.CostUnknown {
		t.Fatalf("drained call outcome = %+v", o)
	}
	if _, err := gateway.Chat(context.Background(), owner, inference.ChatRequest{Model: "alpha:m", Messages: hello}); inference.AsError(err).Kind != inference.KindCanceled || len(ledger.Entries()) != 1 {
		t.Fatalf("a call after Stop = %v with %d entries; it must be refused before any entry", err, len(ledger.Entries()))
	}
}
