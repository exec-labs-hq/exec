package inference_test

import (
	"context"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/exec/api/internal/inference"
	"github.com/exec/api/internal/inference/inferencetest"
)

const key = "exec-decide-v1-0123456789abcdef"

// purchaser is a provider that counts every paid decision it is asked to make.
type purchaser struct {
	*inferencetest.Provider
	purchases atomic.Int32
}

// newPurchaser buys a decision whose ID is its purchase number, so a replay is
// distinguishable from a second purchase. gate, when set, holds each call.
func newPurchaser(gate <-chan struct{}) *purchaser {
	p := &purchaser{Provider: &inferencetest.Provider{}}
	p.DecideFunc = func(context.Context, inference.DecisionRequest) (inference.DecisionResponse, error) {
		n := p.purchases.Add(1)
		if gate != nil {
			<-gate
		}
		return inference.DecisionResponse{ID: "gen-" + string(rune('0'+n)), Model: "typesafe/jev-1.13"}, nil
	}
	return p
}

// gatewayWith builds a Gateway over shared durable state. A second Gateway over
// the same ledger and store is a server restart.
func gatewayWith(t *testing.T, p *purchaser, ledger *inferencetest.Ledger, store *inferencetest.IdempotencyStore) *inference.Gateway {
	t.Helper()
	registry, err := inference.NewRegistry(inference.Provider{Name: "alpha", Decide: p})
	if err != nil {
		t.Fatal(err)
	}
	gateway, err := inference.NewGateway(inference.GatewayConfig{
		Registry: registry, Ledger: ledger, Idempotency: store,
		Policy: inference.Policy{DefaultProvider: "alpha",
			Aliases: map[string]string{"decide": "alpha:typesafe/jev-1.13"}, Allowed: []string{"alpha:typesafe/*"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(gateway.Stop)
	return gateway
}

func TestKeyedDecisionAfterLostResponseReplaysWithoutBuying(t *testing.T) {
	p, ledger := newPurchaser(nil), &inferencetest.Ledger{}
	gateway := gatewayWith(t, p, ledger, &inferencetest.IdempotencyStore{})

	first, replayed, err := gateway.DecideOnce(context.Background(), owner, key, decision("decide"))
	if err != nil || replayed {
		t.Fatalf("first = %+v replayed=%v err=%v", first, replayed, err)
	}
	// The caller never saw first. Its retry must get the same answer.
	second, replayed, err := gateway.DecideOnce(context.Background(), owner, key, decision("decide"))
	if err != nil || !replayed || second.ID != first.ID {
		t.Fatalf("retry = %+v replayed=%v err=%v, want replay of %s", second, replayed, err, first.ID)
	}
	if got := p.purchases.Load(); got != 1 {
		t.Fatalf("purchases = %d, want 1", got)
	}
	if got := len(ledger.Entries()); got != 1 {
		t.Fatalf("ledger entries = %d, want 1: a replay is not a paid call", got)
	}
}

// The caller's deadline passes while the provider is still working. The call
// must finish and be recorded, so the retry finds the answer.
func TestKeyedDecisionSurvivesCallerGivingUp(t *testing.T) {
	gate := make(chan struct{})
	p := newPurchaser(gate)
	gateway := gatewayWith(t, p, &inferencetest.Ledger{}, &inferencetest.IdempotencyStore{})

	ctx, giveUp := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() {
		_, _, err := gateway.DecideOnce(ctx, owner, key, decision("decide"))
		done <- err
	}()
	waitFor(t, func() bool { return p.purchases.Load() == 1 })
	giveUp()
	// A retry while the first call is still running must not buy again.
	if _, _, err := gateway.DecideOnce(context.Background(), owner, key, decision("decide")); inference.AsError(err).Kind != inference.KindIdempotencyInProgress {
		t.Fatalf("concurrent retry err = %v, want idempotency_in_progress", err)
	}
	close(gate)
	if err := <-done; err != nil {
		t.Fatalf("the abandoned call failed: %v (it must run to completion)", err)
	}
	replay, replayed, err := gateway.DecideOnce(context.Background(), owner, key, decision("decide"))
	if err != nil || !replayed || replay.ID != "gen-1" {
		t.Fatalf("retry = %+v replayed=%v err=%v", replay, replayed, err)
	}
	if got := p.purchases.Load(); got != 1 {
		t.Fatalf("purchases = %d, want 1", got)
	}
}

func TestKeyedDecisionSurvivesServerRestart(t *testing.T) {
	p, ledger, store := newPurchaser(nil), &inferencetest.Ledger{}, &inferencetest.IdempotencyStore{}
	first, _, err := gatewayWith(t, p, ledger, store).DecideOnce(context.Background(), owner, key, decision("decide"))
	if err != nil {
		t.Fatal(err)
	}
	restarted := gatewayWith(t, p, ledger, store)
	replay, replayed, err := restarted.DecideOnce(context.Background(), owner, key, decision("decide"))
	if err != nil || !replayed || replay.ID != first.ID {
		t.Fatalf("after restart = %+v replayed=%v err=%v", replay, replayed, err)
	}
	if got := p.purchases.Load(); got != 1 {
		t.Fatalf("purchases = %d, want 1", got)
	}
}

func TestConcurrentKeyedRetriesBuyOnce(t *testing.T) {
	gate := make(chan struct{})
	p := newPurchaser(gate)
	gateway := gatewayWith(t, p, &inferencetest.Ledger{}, &inferencetest.IdempotencyStore{})

	const attempts = 24
	var wg sync.WaitGroup
	var answered, waiting atomic.Int32
	for range attempts {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, _, err := gateway.DecideOnce(context.Background(), owner, key, decision("decide"))
			switch {
			case err == nil:
				answered.Add(1)
			case inference.AsError(err).Kind == inference.KindIdempotencyInProgress:
				waiting.Add(1)
			default:
				t.Errorf("unexpected error: %v", err)
			}
		}()
	}
	waitFor(t, func() bool { return p.purchases.Load() == 1 && waiting.Load() == attempts-1 })
	close(gate)
	wg.Wait()
	if got := p.purchases.Load(); got != 1 || answered.Load() != 1 {
		t.Fatalf("purchases = %d, answered = %d, want exactly one of each", got, answered.Load())
	}
}

func TestIdempotencyKeysAreScopedToTheUser(t *testing.T) {
	p, store := newPurchaser(nil), &inferencetest.IdempotencyStore{}
	gateway := gatewayWith(t, p, &inferencetest.Ledger{}, store)
	other := inference.Owner{UserID: "user_b"}

	a, _, err := gateway.DecideOnce(context.Background(), owner, key, decision("decide"))
	if err != nil {
		t.Fatal(err)
	}
	b, replayed, err := gateway.DecideOnce(context.Background(), other, key, decision("decide"))
	if err != nil || replayed || b.ID == a.ID {
		t.Fatalf("other user = %+v replayed=%v err=%v: must buy its own decision", b, replayed, err)
	}
	// Each user's own retry replays that user's own answer.
	if again, replayed, err := gateway.DecideOnce(context.Background(), other, key, decision("decide")); err != nil || !replayed || again.ID != b.ID {
		t.Fatalf("other user replay = %+v replayed=%v err=%v", again, replayed, err)
	}
	if got := p.purchases.Load(); got != 2 {
		t.Fatalf("purchases = %d, want one per user", got)
	}
}

func TestKeyReuseForADifferentRequestIsRefusedWithoutBuying(t *testing.T) {
	p := newPurchaser(nil)
	gateway := gatewayWith(t, p, &inferencetest.Ledger{}, &inferencetest.IdempotencyStore{})
	if _, _, err := gateway.DecideOnce(context.Background(), owner, key, decision("decide")); err != nil {
		t.Fatal(err)
	}
	changed := decision("decide")
	changed.State = inference.Text("another state")
	_, _, err := gateway.DecideOnce(context.Background(), owner, key, changed)
	if inference.AsError(err).Kind != inference.KindIdempotencyMismatch {
		t.Fatalf("err = %v, want idempotency_key_reuse", err)
	}
	if got := p.purchases.Load(); got != 1 {
		t.Fatalf("purchases = %d, want 1", got)
	}
}
