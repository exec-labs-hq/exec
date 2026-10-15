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
