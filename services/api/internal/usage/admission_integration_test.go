package usage

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/exec/api/internal/inference"
	"github.com/google/uuid"
)

func TestAdmissionEnforcesLimitsAtomically(t *testing.T) {
	ctx, pool, userID, _ := ledgerFixture(t)
	repo := NewRepository(pool)
	now := time.Now()
	entry := func(limits inference.Limits, at time.Time) inference.LedgerEntry {
		return inference.LedgerEntry{ID: uuid.NewString(), Owner: inference.Owner{UserID: userID},
			Operation: inference.OperationCompletion, Provider: "openrouter", ModelRequested: "fast",
			StartedAt: at, Limits: limits}
	}
	kindOf := func(err error) inference.Kind {
		var typed *inference.Error
		if errors.As(err, &typed) {
			return typed.Kind
		}
		return ""
	}

	// Concurrency: many simultaneous Begins admit exactly the limit, because
	// they are serialized by the per-user lock rather than racing a count.
	concurrent := inference.Limits{MaxConcurrent: 3}
	var wg sync.WaitGroup
	results := make([]error, 12)
	for i := range results {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			results[i] = repo.Begin(ctx, entry(concurrent, now))
		}(i)
	}
	wg.Wait()
	admitted := 0
	for _, err := range results {
		switch {
		case err == nil:
			admitted++
		case kindOf(err) != inference.KindRateLimited:
			t.Fatalf("unexpected refusal: %v", err)
		}
	}
	if admitted != 3 {
		t.Fatalf("admitted %d concurrent calls, want exactly 3", admitted)
	}

	// Orphans: a pending entry older than any call can live was lost with its
	// process. It is settled as abandoned and stops counting as in flight.
	if _, err := pool.Exec(ctx, `UPDATE inference_requests SET created_at = created_at - $2::interval
		WHERE user_id = $1`, userID, (orphanAfter + time.Minute).String()); err != nil {
		t.Fatal(err)
	}
	if err := repo.Begin(ctx, entry(concurrent, now)); err != nil {
		t.Fatalf("orphans must not hold concurrency slots: %v", err)
	}
	var abandoned int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM inference_requests WHERE user_id=$1 AND status='error'
		AND error_code='abandoned' AND cost_state='unknown' AND cost_usd IS NULL`, userID).Scan(&abandoned); err != nil {
		t.Fatal(err)
	}
	if abandoned != 3 {
		t.Fatalf("abandoned = %d, want the 3 orphans settled with an unknown cost", abandoned)
	}

	// Rate: one call is in the last minute, so a limit of 2 admits one more and
	// refuses the next, with the time until the oldest call leaves the window.
	rate := inference.Limits{MaxPerMinute: 2}
	if err := repo.Begin(ctx, entry(rate, now.Add(time.Second))); err != nil {
		t.Fatalf("second call in a minute: %v", err)
	}
	err := repo.Begin(ctx, entry(rate, now.Add(2*time.Second)))
	var typed *inference.Error
	if !errors.As(err, &typed) || typed.Kind != inference.KindRateLimited ||
		typed.RetryAfter < 50*time.Second || typed.RetryAfter > time.Minute {
		t.Fatalf("rate refusal = %+v", typed)
	}

	// Budget: reported spend in the last 24 hours, compared exactly.
	if _, err := pool.Exec(ctx, `UPDATE inference_requests SET status='ok', cost_state='reported', cost_usd=0.6
		WHERE user_id=$1`, userID); err != nil {
		t.Fatal(err)
	}
	if err := repo.Begin(ctx, entry(inference.Limits{DailyBudgetUSD: "3.000000000001"}, now)); err != nil {
		t.Fatalf("spend 3.00 is under a 3.000000000001 budget: %v", err)
	}
	if err := repo.Begin(ctx, entry(inference.Limits{DailyBudgetUSD: "3"}, now)); kindOf(err) != inference.KindQuotaExceeded {
		t.Fatalf("spend 3.00 reaches a 3.00 budget, got %v", err)
	}
	if err := repo.Begin(ctx, entry(inference.Limits{DailyBudgetUSD: "3"}, now.Add(25*time.Hour))); err != nil {
		t.Fatalf("spend older than 24 hours must not count: %v", err)
	}
}

func TestSettlementSerializesWithUserAdmission(t *testing.T) {
	ctx, pool, userID, _ := ledgerFixture(t)
	repo := NewRepository(pool)
	id := uuid.NewString()
	if err := repo.Begin(ctx, inference.LedgerEntry{ID: id, Owner: inference.Owner{UserID: userID},
		Operation: inference.OperationDecision, Provider: "openrouter", ModelRequested: "decide",
		StartedAt: time.Now(), Limits: inference.Limits{DailyBudgetUSD: "5"}}); err != nil {
		t.Fatal(err)
	}
	lock, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer lock.Rollback(ctx)
	if _, err := lock.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended('inference_user:' || $1, 0))`, userID); err != nil {
		t.Fatal(err)
	}
	finished := make(chan error, 1)
	go func() {
		finished <- repo.Finish(context.Background(), id, inference.Outcome{Status: inference.OutcomeOK,
			Cost: inference.CostReported, Usage: inference.Usage{Cost: "5"}})
	}()
	select {
	case err := <-finished:
		t.Fatalf("settlement crossed the user's admission lock before release: %v", err)
	case <-time.After(300 * time.Millisecond):
	}
	if err := lock.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-finished:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("settlement did not finish after admission lock released")
	}
	err = repo.Begin(ctx, inference.LedgerEntry{ID: uuid.NewString(), Owner: inference.Owner{UserID: userID},
		Operation: inference.OperationDecision, Provider: "openrouter", ModelRequested: "decide",
		StartedAt: time.Now(), Limits: inference.Limits{DailyBudgetUSD: "5"}})
	var refusal *inference.Error
	if !errors.As(err, &refusal) || refusal.Kind != inference.KindQuotaExceeded {
		t.Fatalf("next call was not refused after budget settled: %v", err)
	}
}
