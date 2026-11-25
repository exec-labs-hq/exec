package usage

import (
	"context"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/exec/api/internal/inference"
	"github.com/exec/api/internal/inference/inferencetest"
)

const storeKey = "exec-decide-v1-0123456789abcdef"

var digestA, digestB = strings.Repeat("a", 64), strings.Repeat("b", 64)

func TestIdempotencyStoreLifecycleAndUserScope(t *testing.T) {
	ctx, pool, userID, _ := ledgerFixture(t)
	repo := NewRepository(pool)
	other := userID + "other"
	if _, err := pool.Exec(ctx, `INSERT INTO users(id,email,email_verified) VALUES($1,$2,true)`, other, other+"@example.com"); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { pool.Exec(ctx, `DELETE FROM users WHERE id=$1`, other) })
	owner, stranger := inference.Owner{UserID: userID}, inference.Owner{UserID: other}

	claim, err := repo.Claim(ctx, owner, storeKey, digestA)
	if err != nil || claim.State != inference.ClaimAcquired {
		t.Fatalf("first claim = %+v %v", claim, err)
	}
	if again, _ := repo.Claim(ctx, owner, storeKey, digestA); again.State != inference.ClaimInProgress {
		t.Fatalf("second claim = %+v, want in progress", again)
	}
	if again, _ := repo.Claim(ctx, owner, storeKey, digestB); again.State != inference.ClaimMismatch {
		t.Fatalf("different digest = %+v, want mismatch", again)
	}
	if err := repo.Complete(ctx, owner, storeKey, claim.Token, []byte(`{"id":"gen-1"}`)); err != nil {
		t.Fatal(err)
	}
	replay, _ := repo.Claim(ctx, owner, storeKey, digestA)
	if replay.State != inference.ClaimReplay || !strings.Contains(string(replay.Response), "gen-1") {
		t.Fatalf("after complete = %+v", replay)
	}
	// Another user with the same key neither sees the answer nor is blocked.
	if theirs, _ := repo.Claim(ctx, stranger, storeKey, digestA); theirs.State != inference.ClaimAcquired {
		t.Fatalf("other user's claim = %+v, want its own acquisition", theirs)
	}
	if err := repo.Complete(ctx, stranger, storeKey, claim.Token, []byte(`{}`)); err == nil {
		t.Fatal("a token from another user's claim completed this one")
	}
}

func TestIdempotencyStoreReleaseAllowsRetryAfterARefusal(t *testing.T) {
	ctx, pool, userID, _ := ledgerFixture(t)
	repo := NewRepository(pool)
	owner := inference.Owner{UserID: userID}

	refused, _ := repo.Claim(ctx, owner, storeKey, digestA)
	if err := repo.Release(ctx, owner, storeKey, refused.Token); err != nil {
		t.Fatal(err)
	}
	if retry, _ := repo.Claim(ctx, owner, storeKey, digestA); retry.State != inference.ClaimAcquired {
		t.Fatalf("retry after release = %+v", retry)
	}
}

// A call that may have been bought is kept, not released, and never acquired again.
func TestIdempotencyStoreKeepsAnOutcomeUnknownClaim(t *testing.T) {
	ctx, pool, userID, _ := ledgerFixture(t)
	repo := NewRepository(pool)
	owner := inference.Owner{UserID: userID}

	first, _ := repo.Claim(ctx, owner, storeKey, digestA)
	if err := repo.MarkUnknown(ctx, owner, storeKey, first.Token); err != nil {
		t.Fatal(err)
	}
	for _, digest := range []string{digestA, digestB} {
		got, _ := repo.Claim(ctx, owner, storeKey, digest)
		want := inference.ClaimOutcomeUnknown
		if digest == digestB {
			want = inference.ClaimMismatch
		}
		if got.State != want {
			t.Fatalf("claim of an unknown outcome with %s = %+v, want state %d", digest[:4], got, want)
		}
	}
	// A release from the same holder must not free it: only a refusal releases.
	if err := repo.Release(ctx, owner, storeKey, first.Token); err != nil {
		t.Fatal(err)
	}
	if still, _ := repo.Claim(ctx, owner, storeKey, digestA); still.State != inference.ClaimOutcomeUnknown {
		t.Fatalf("release freed an unknown outcome: %+v", still)
	}
	// The original attempt's late answer heals it.
	if err := repo.Complete(ctx, owner, storeKey, first.Token, []byte(`{"id":"late"}`)); err != nil {
		t.Fatalf("late completion: %v", err)
	}
	if replay, _ := repo.Claim(ctx, owner, storeKey, digestA); replay.State != inference.ClaimReplay {
		t.Fatalf("after healing = %+v", replay)
	}
}

// A pending claim whose server died is not free after the lease: the provider
// may have charged it. Only the retention expiry frees the key.
func TestIdempotencyStorePendingPastTheLeaseIsUnknownNotFree(t *testing.T) {
	ctx, pool, userID, _ := ledgerFixture(t)
	repo := NewRepository(pool)
	owner := inference.Owner{UserID: userID}

	dead, _ := repo.Claim(ctx, owner, storeKey, digestA)
	if _, err := pool.Exec(ctx, `UPDATE inference_idempotency SET claimed_at = now() - ($2::bigint * interval '1 millisecond') WHERE user_id=$1`, userID, (inference.IdempotencyLease + time.Minute).Milliseconds()); err != nil {
		t.Fatal(err)
	}
	if got, _ := repo.Claim(ctx, owner, storeKey, digestA); got.State != inference.ClaimOutcomeUnknown {
		t.Fatalf("past the lease = %+v, want outcome unknown", got)
	}
	if err := repo.Complete(ctx, owner, storeKey, dead.Token, []byte(`{"id":"slow"}`)); err != nil {
		t.Fatalf("the slow holder could not complete: %v", err)
	}
	if replay, _ := repo.Claim(ctx, owner, storeKey, digestA); replay.State != inference.ClaimReplay {
		t.Fatalf("after completion = %+v", replay)
	}
	// Retention expiry is what frees a key for good.
	if _, err := pool.Exec(ctx, `UPDATE inference_idempotency SET expires_at = now() - interval '1 second' WHERE user_id=$1`, userID); err != nil {
		t.Fatal(err)
	}
	if fresh, _ := repo.Claim(ctx, owner, storeKey, digestA); fresh.State != inference.ClaimAcquired {
		t.Fatalf("after expiry = %+v", fresh)
	}
}

func TestIdempotencyStoreExpiredRecordsAreReplacedAndPruned(t *testing.T) {
	ctx, pool, userID, _ := ledgerFixture(t)
	repo := NewRepository(pool)
	owner := inference.Owner{UserID: userID}
	claim, _ := repo.Claim(ctx, owner, storeKey, digestA)
	if err := repo.Complete(ctx, owner, storeKey, claim.Token, []byte(`{"id":"old"}`)); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `UPDATE inference_idempotency SET expires_at = now() - interval '1 second' WHERE user_id=$1`, userID); err != nil {
		t.Fatal(err)
	}
	fresh, _ := repo.Claim(ctx, owner, storeKey, digestB)
	if fresh.State != inference.ClaimAcquired {
		t.Fatalf("after expiry = %+v, want a fresh claim", fresh)
	}
	// Expired rows of users who never return are pruned by anyone's Claim.
	if _, err := pool.Exec(ctx, `UPDATE inference_idempotency SET expires_at = now() - interval '1 second' WHERE user_id=$1`, userID); err != nil {
		t.Fatal(err)
	}
	if _, err := repo.Claim(ctx, owner, "exec-decide-v1-another-key-0001", digestA); err != nil {
		t.Fatal(err)
	}
	var left int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM inference_idempotency WHERE user_id=$1 AND idempotency_key=$2`, userID, storeKey).Scan(&left); err != nil || left != 0 {
		t.Fatalf("expired row count = %d (%v), want it pruned", left, err)
	}
}

// Many concurrent claimants on the real database: exactly one wins.
func TestIdempotencyStoreConcurrentClaimsHaveOneWinner(t *testing.T) {
	ctx, pool, userID, _ := ledgerFixture(t)
	repo := NewRepository(pool)
	owner := inference.Owner{UserID: userID}
	var winners, waiting atomic.Int32
	var wg sync.WaitGroup
	for range 16 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			claim, err := repo.Claim(ctx, owner, storeKey, digestA)
			switch {
			case err != nil:
				t.Error(err)
			case claim.State == inference.ClaimAcquired:
				winners.Add(1)
			case claim.State == inference.ClaimInProgress:
				waiting.Add(1)
			default:
				t.Errorf("unexpected claim %+v", claim)
			}
		}()
	}
	wg.Wait()
	if winners.Load() != 1 || waiting.Load() != 15 {
		t.Fatalf("winners=%d waiting=%d, want 1 and 15", winners.Load(), waiting.Load())
	}
}

// End to end over the real ledger and store: a restarted gateway, a lost
// response, and concurrent retries all make one purchase and one ledger row.
func TestKeyedDecisionsBuyOnceOverTheRealLedgerAndStore(t *testing.T) {
	ctx, pool, userID, _ := ledgerFixture(t)
	repo := NewRepository(pool)
	var purchases atomic.Int32
	provider := &inferencetest.Provider{DecideFunc: func(context.Context, inference.DecisionRequest) (inference.DecisionResponse, error) {
		purchases.Add(1)
		return inference.DecisionResponse{ID: "gen-real", Model: "typesafe/jev-1.13"}, nil
	}}
	newGateway := func() *inference.Gateway {
		registry, err := inference.NewRegistry(inference.Provider{Name: "alpha", Decide: provider})
		if err != nil {
			t.Fatal(err)
		}
		gateway, err := inference.NewGateway(inference.GatewayConfig{Registry: registry, Ledger: repo, Idempotency: repo,
			Policy: inference.Policy{DefaultProvider: "alpha", Aliases: map[string]string{"decide": "alpha:typesafe/jev-1.13"},
				Allowed: []string{"alpha:typesafe/*"}}})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(gateway.Stop)
		return gateway
	}
	request := inference.DecisionRequest{Model: "decide", State: inference.Text("state"),
		Questions: map[string]inference.Question{"ok": {Type: inference.QuestionNoul, Instructions: inference.Text("Ok?")}}}
	owner := inference.Owner{UserID: userID}

	var wg sync.WaitGroup
	for range 8 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, _, _ = newGateway().DecideOnce(ctx, owner, storeKey, request) // each attempt is its own "server"
		}()
	}
	wg.Wait()
	response, replayed, err := newGateway().DecideOnce(ctx, owner, storeKey, request)
	if err != nil || !replayed || response.ID != "gen-real" {
		t.Fatalf("final retry = %+v replayed=%v err=%v", response, replayed, err)
	}
	var rows int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM inference_requests WHERE user_id=$1 AND capability='decision'`, userID).Scan(&rows); err != nil {
		t.Fatal(err)
	}
	if purchases.Load() != 1 || rows != 1 {
		t.Fatalf("purchases=%d ledger rows=%d, want 1 and 1", purchases.Load(), rows)
	}
}
