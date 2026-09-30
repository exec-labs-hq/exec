package inference_test

import (
	"context"
	"errors"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/exec/api/internal/inference"
	"github.com/exec/api/internal/inference/inferencetest"
)

// failingOnce makes the provider's first purchase fail with err, having already
// counted it: the provider did receive the call.
func failingOnce(p *purchaser, err error) {
	good := p.DecideFunc
	var failFirst atomic.Bool
	failFirst.Store(true)
	p.DecideFunc = func(ctx context.Context, r inference.DecisionRequest) (inference.DecisionResponse, error) {
		if failFirst.CompareAndSwap(true, false) {
			p.purchases.Add(1)
			return inference.DecisionResponse{}, err
		}
		return good(ctx, r)
	}
}

// Every failure that can happen after the provider accepted and charged the
// call keeps the key. A retry must not send a second paid request.
func TestAmbiguousProviderFailureIsNeverBoughtAgain(t *testing.T) {
	for _, kind := range []inference.Kind{
		inference.KindTimeout, inference.KindNetwork, inference.KindBadResponse,
		inference.KindUpstreamFailure, inference.KindUpstreamBusy, inference.KindCanceled, inference.KindInternal,
	} {
		t.Run(string(kind), func(t *testing.T) {
			p := newPurchaser(nil)
			failingOnce(p, &inference.Error{Kind: kind})
			gateway := gatewayWith(t, p, &inferencetest.Ledger{}, &inferencetest.IdempotencyStore{})

			if _, _, err := gateway.DecideOnce(context.Background(), owner, key, decision("decide")); inference.AsError(err).Kind != kind {
				t.Fatalf("first attempt err = %v, want %s", err, kind)
			}
			_, _, err := gateway.DecideOnce(context.Background(), owner, key, decision("decide"))
			if got := inference.AsError(err).Kind; got != inference.KindIdempotencyOutcomeUnknown {
				t.Fatalf("retry err = %v, want idempotency_outcome_unknown", err)
			}
			if inference.AsError(err).Kind.Retryable() {
				t.Fatal("an unknown outcome must not invite an automatic retry")
			}
			if got := p.purchases.Load(); got != 1 {
				t.Fatalf("provider purchases = %d, want 1", got)
			}
		})
	}
}

// A refusal before the provider did any work bought nothing, so the key is free.
func TestDefinitiveRefusalReleasesTheKey(t *testing.T) {
	for _, kind := range []inference.Kind{
		inference.KindInvalidRequest, inference.KindRateLimited, inference.KindMeteringUnavailable,
		inference.KindOutOfCredits, inference.KindProviderCredentials, inference.KindForbidden,
		inference.KindModelUnavailable, inference.KindUpstreamRejected, inference.KindTooLarge,
	} {
		t.Run(string(kind), func(t *testing.T) {
			p := newPurchaser(nil)
			failingOnce(p, &inference.Error{Kind: kind})
			gateway := gatewayWith(t, p, &inferencetest.Ledger{}, &inferencetest.IdempotencyStore{})

			if _, _, err := gateway.DecideOnce(context.Background(), owner, key, decision("decide")); err == nil {
				t.Fatal("first attempt should fail")
			}
			got, replayed, err := gateway.DecideOnce(context.Background(), owner, key, decision("decide"))
			if err != nil || replayed || got.ID == "" {
				t.Fatalf("retry = %+v replayed=%v err=%v: a refusal leaves nothing to replay", got, replayed, err)
			}
		})
	}
}

// The classification is an allowlist: a kind nobody thought about must keep the key.
func TestUnrecognizedFailureKindKeepsTheKey(t *testing.T) {
	p := newPurchaser(nil)
	failingOnce(p, &inference.Error{Kind: inference.Kind("something_new")})
	gateway := gatewayWith(t, p, &inferencetest.Ledger{}, &inferencetest.IdempotencyStore{})
	gateway.DecideOnce(context.Background(), owner, key, decision("decide"))
	if _, _, err := gateway.DecideOnce(context.Background(), owner, key, decision("decide")); inference.AsError(err).Kind != inference.KindIdempotencyOutcomeUnknown {
		t.Fatalf("retry err = %v", err)
	}
	if p.purchases.Load() != 1 {
		t.Fatalf("provider purchases = %d, want 1", p.purchases.Load())
	}
}

// A call that outlives the lease may be a dead server or a slow one; either way
// the provider may have charged it. A retry must not buy, and the original
// attempt's answer, when it arrives, still completes the record.
func TestClaimPastTheLeaseIsUnknownNotFree(t *testing.T) {
	var mu sync.Mutex
	now := time.Now()
	store := &inferencetest.IdempotencyStore{Now: func() time.Time { mu.Lock(); defer mu.Unlock(); return now }}
	gate := make(chan struct{})
	p := newPurchaser(gate)
	gateway := gatewayWith(t, p, &inferencetest.Ledger{}, store)

	original := make(chan inference.DecisionResponse, 1)
	go func() {
		response, _, _ := gateway.DecideOnce(context.Background(), owner, key, decision("decide"))
		original <- response
	}()
	waitFor(t, func() bool { return p.purchases.Load() == 1 })
	if _, _, err := gateway.DecideOnce(context.Background(), owner, key, decision("decide")); inference.AsError(err).Kind != inference.KindIdempotencyInProgress {
		t.Fatalf("within the lease: err=%v, want idempotency_in_progress", err)
	}
	mu.Lock()
	now = now.Add(inference.IdempotencyLease + time.Second)
	mu.Unlock()

	if _, _, err := gateway.DecideOnce(context.Background(), owner, key, decision("decide")); inference.AsError(err).Kind != inference.KindIdempotencyOutcomeUnknown {
		t.Fatalf("past the lease: err=%v, want idempotency_outcome_unknown", err)
	}
	if got := p.purchases.Load(); got != 1 {
		t.Fatalf("provider purchases = %d, want 1: the gateway bought on top of a claim it could not account for", got)
	}
	close(gate)
	first := <-original
	replay, replayed, err := gateway.DecideOnce(context.Background(), owner, key, decision("decide"))
	if err != nil || !replayed || replay.ID != first.ID {
		t.Fatalf("replay = %+v replayed=%v err=%v, want the original answer %s", replay, replayed, err, first.ID)
	}
}

func TestKeyedDecisionFailsClosedWhenTheStoreIsDown(t *testing.T) {
	p := newPurchaser(nil)
	store := &inferencetest.IdempotencyStore{ClaimErr: errors.New("database down")}
	gateway := gatewayWith(t, p, &inferencetest.Ledger{}, store)
	_, _, err := gateway.DecideOnce(context.Background(), owner, key, decision("decide"))
	if inference.AsError(err).Kind != inference.KindMeteringUnavailable || p.purchases.Load() != 0 {
		t.Fatalf("err = %v purchases = %d, want a refusal before any purchase", err, p.purchases.Load())
	}
}

func TestIdempotencyKeyIsValidated(t *testing.T) {
	p := newPurchaser(nil)
	gateway := gatewayWith(t, p, &inferencetest.Ledger{}, &inferencetest.IdempotencyStore{})
	for _, bad := range []string{"", "short", strings.Repeat("k", 129), "has space in it 123456", "comma,separated,keys,1"} {
		if _, _, err := gateway.DecideOnce(context.Background(), owner, bad, decision("decide")); inference.AsError(err).Kind != inference.KindInvalidRequest {
			t.Errorf("key %q err = %v, want invalid_request", bad, err)
		}
	}
	if p.purchases.Load() != 0 {
		t.Fatal("an invalid key reached the provider")
	}
}

func waitFor(t *testing.T, condition func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for !condition() {
		if time.Now().After(deadline) {
			t.Fatal("condition not reached in time")
		}
		time.Sleep(time.Millisecond)
	}
}
