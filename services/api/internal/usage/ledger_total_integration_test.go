package usage

import (
	"strings"
	"testing"
	"time"

	"github.com/exec/api/internal/inference"
	"github.com/google/uuid"
)

// Finish is total: a malformed optional field is dropped and the request still
// settles. Only a database that cannot be reached leaves a request pending.
func TestLedgerFinishSettlesDespiteMalformedFields(t *testing.T) {
	ctx, pool, userID, _ := ledgerFixture(t)
	repo := NewRepository(pool)
	id := uuid.NewString()
	// Text Postgres rejects outright: a NUL byte, and a multibyte string whose
	// byte-truncation would split a rune.
	long := strings.Repeat("é", 200)
	if err := repo.Begin(ctx, inference.LedgerEntry{ID: id, Owner: inference.Owner{UserID: userID},
		Operation: inference.OperationCompletion, Provider: "openrouter", ModelRequested: "fast\x00" + long,
		StartedAt: time.Now()}); err != nil {
		t.Fatalf("user-supplied text must never fail Begin: %v", err)
	}
	usage := inference.Usage{
		Cost: "0.000019800000000000004",     // unrepresentable in numeric(24,12)
		Raw:  []byte(`{"note":"a\u0000b"}`), // jsonb rejects \u0000
		Meters: []inference.Meter{
			{Name: inference.MeterInputTokens, Unit: inference.UnitToken, Quantity: 10, Cost: "0.000019800000000000004"},
			{Name: "Bad Meter", Unit: inference.UnitToken, Quantity: 1},
			{Name: inference.MeterOutputTokens, Unit: inference.UnitToken, Quantity: -4},
			{Name: inference.MeterOutputTokens, Unit: inference.UnitToken, Quantity: 5},
			{Name: inference.MeterOutputTokens, Unit: inference.UnitToken, Quantity: 7},
		},
	}
	if err := repo.Finish(ctx, id, inference.Outcome{Status: inference.OutcomeOK, Cost: inference.CostReported,
		ProviderRequestID: "gen-\x00" + long, ModelResolved: "anthropic/\x00" + long, Usage: usage}); err != nil {
		t.Fatalf("malformed optional fields must not strand the request: %v", err)
	}
	h := readHeader(t, ctx, pool, id)
	if h.status != "ok" || h.costState != "unknown" || h.cost != nil || h.report != "{}" ||
		strings.ContainsRune(h.model, 0) || len(h.model) > maxLedgerModel {
		t.Fatalf("header = %+v", h)
	}
	if h.providerID != nil {
		t.Fatalf("an over-long generation ID must be dropped, not truncated into a different ID: %q", *h.providerID)
	}
	if got, want := readMeters(t, ctx, pool, id), "input_tokens:token=10 output_tokens:token=5"; got != want {
		t.Fatalf("meters = %q, want %q", got, want)
	}
	var requested string
	if err := pool.QueryRow(ctx, `SELECT model_requested FROM inference_requests WHERE id=$1`, id).Scan(&requested); err != nil {
		t.Fatal(err)
	}
	if strings.ContainsRune(requested, 0) || len(requested) > maxLedgerModel || !strings.HasPrefix(requested, "fast") {
		t.Fatalf("model_requested = %q", requested)
	}
}
