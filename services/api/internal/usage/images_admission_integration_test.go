package usage

import (
	"errors"
	"testing"
	"time"

	"github.com/exec/api/internal/inference"
	"github.com/google/uuid"
)

func TestCanvasImagesReservationsParticipateInSharedAdmission(t *testing.T) {
	ctx, pool, userID, _ := ledgerFixture(t)
	repo := NewRepository(pool)
	entry := func(operation inference.Operation, estimate string) inference.LedgerEntry {
		return inference.LedgerEntry{
			ID: uuid.NewString(), Owner: inference.Owner{UserID: userID}, Operation: operation, Provider: "openrouter", ModelRequested: "google/gemini-3-pro-image", StartedAt: time.Now(), Limits: inference.Limits{DailyBudgetUSD: "1"}, EstimatedCostUSD: estimate}
	}
	first := entry(inference.OperationImage, "0.6")
	if err := repo.Begin(ctx, first); err != nil {
		t.Fatal(err)
	}
	var actual *string
	var reserved string
	if err := pool.QueryRow(ctx, `SELECT cost_usd::text,reserved_cost_usd::text FROM inference_requests WHERE id=$1`, first.ID).Scan(&actual, &reserved); err != nil {
		t.Fatal(err)
	}
	if actual != nil || reserved != "0.600000000000" {
		t.Fatalf("reservation overwrote actual: cost=%v reserved=%s", actual, reserved)
	}
	var refused *inference.Error
	if err := repo.Begin(ctx, entry(inference.OperationImage, "0.5")); !errors.As(err, &refused) || refused.Kind != inference.KindQuotaExceeded {
		t.Fatalf("pending reservation not budgeted: %v", err)
	}
	limited := entry(inference.OperationDecision, "")
	limited.Limits = inference.Limits{MaxConcurrent: 1}
	if err := repo.Begin(ctx, limited); !errors.As(err, &refused) || refused.Kind != inference.KindRateLimited {
		t.Fatalf("image did not hold shared concurrency: %v", err)
	}
	if err := repo.Finish(ctx, first.ID, inference.Outcome{Status: inference.OutcomeOK, Cost: inference.CostReported, Usage: inference.Usage{Cost: "0.1"}}); err != nil {
		t.Fatal(err)
	}
	if err := repo.Begin(ctx, entry(inference.OperationImage, "0.5")); err != nil {
		t.Fatalf("settled reservation still consumed budget: %v", err)
	}
}

func TestRollingBudgetKeepsUnknownReservationsAndReleasesUnchargedOutcomes(t *testing.T) {
	ctx, pool, userID, _ := ledgerFixture(t)
	repo := NewRepository(pool)
	newEntry := func(op inference.Operation, estimate string) inference.LedgerEntry {
		return inference.LedgerEntry{
			ID: uuid.NewString(), Owner: inference.Owner{UserID: userID}, Operation: op,
			Provider: "openrouter", ModelRequested: "google/lyria-3-pro-preview",
			StartedAt: time.Now(), Limits: inference.Limits{DailyBudgetUSD: "1"}, EstimatedCostUSD: estimate,
		}
	}
	var refused *inference.Error

	// 1. Pre-dispatch / 4xx uncharged refusal (CostNone -> cost_state='none', cost_usd=0) releases its reservation.
	uncharged := newEntry(inference.OperationMusic, "0.8")
	if err := repo.Begin(ctx, uncharged); err != nil {
		t.Fatal(err)
	}
	if err := repo.Finish(ctx, uncharged.ID, inference.Outcome{Status: inference.OutcomeError, Cost: inference.CostNone, ErrorCode: "invalid_request"}); err != nil {
		t.Fatal(err)
	}

	// 2. Reported zero charge (CostReported, Cost="0") replaces reservation with 0.
	zeroCharged := newEntry(inference.OperationMusic, "0.8")
	if err := repo.Begin(ctx, zeroCharged); err != nil {
		t.Fatal(err)
	}
	if err := repo.Finish(ctx, zeroCharged.ID, inference.Outcome{Status: inference.OutcomeOK, Cost: inference.CostReported, Usage: inference.Usage{Cost: "0"}}); err != nil {
		t.Fatal(err)
	}

	// 3. Settled unknown-cost call (e.g. speech stream without usage.cost or mid-stream abort)
	// retains reserved_cost_usd in rolling 24h exposure.
	unknownSettled := newEntry(inference.OperationVoice, "0.6")
	if err := repo.Begin(ctx, unknownSettled); err != nil {
		t.Fatal(err)
	}
	if err := repo.Finish(ctx, unknownSettled.ID, inference.Outcome{Status: inference.OutcomeOK, Cost: inference.CostUnknown}); err != nil {
		t.Fatal(err)
	}
	if err := repo.Begin(ctx, newEntry(inference.OperationMusic, "0.5")); !errors.As(err, &refused) || refused.Kind != inference.KindQuotaExceeded {
		t.Fatalf("settled unknown-cost reservation must remain in 24h budget exposure, got %v", err)
	}
	if err := repo.Begin(ctx, newEntry(inference.OperationMusic, "0.4")); err != nil {
		t.Fatalf("0.6 unknown reservation + 0.4 new reservation fits within 1.00 budget: %v", err)
	}
}
