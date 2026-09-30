package usage

import (
	"context"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/exec/api/internal/inference"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
)

type header struct {
	status, costState, errorCode, model, report, epoch string
	cost, providerID, org                              *string
	durationMS                                         *int64
	completed                                          bool
}

// ledgerFixture creates an isolated user and organization, removed afterwards.
func ledgerFixture(t *testing.T) (context.Context, *pgxpool.Pool, string, string) {
	t.Helper()
	url := os.Getenv("EXEC_TEST_DATABASE_URL")
	if url == "" {
		t.Skip("EXEC_TEST_DATABASE_URL is not set")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	// Cleanups run last-in first-out: the pool closes after the rows are gone.
	t.Cleanup(pool.Close)
	suffix := strings.ReplaceAll(uuid.NewString(), "-", "")
	userID, orgID := "user_"+suffix, "org_"+suffix
	if _, err := pool.Exec(ctx, `INSERT INTO users(id,email,email_verified) VALUES($1,$2,true)`, userID, suffix+"@example.com"); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO organizations(id,name,slug,created_by_user_id) VALUES($1,'Ledger','ledger-'||$2,$3)`,
		orgID, suffix, userID); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		for _, statement := range []string{
			`DELETE FROM inference_requests WHERE user_id=$1`,
			`DELETE FROM organizations WHERE created_by_user_id=$1`,
			`DELETE FROM users WHERE id=$1`,
		} {
			if _, err := pool.Exec(ctx, statement, userID); err != nil {
				t.Errorf("cleanup %q: %v", statement, err)
			}
		}
	})
	return ctx, pool, userID, orgID
}

func readHeader(t *testing.T, ctx context.Context, pool *pgxpool.Pool, id string) header {
	t.Helper()
	var h header
	if err := pool.QueryRow(ctx, `SELECT status, cost_state, error_code, model_resolved, provider_report::text,
		ownership_epoch, trim_scale(cost_usd)::text, provider_request_id, organization_id, duration_ms, completed_at IS NOT NULL
		FROM inference_requests WHERE id=$1`, id).Scan(&h.status, &h.costState, &h.errorCode, &h.model, &h.report,
		&h.epoch, &h.cost, &h.providerID, &h.org, &h.durationMS, &h.completed); err != nil {
		t.Fatalf("read %s: %v", id, err)
	}
	return h
}

// readMeters renders a request's meter lines as "meter:unit=quantity[@cost]".
func readMeters(t *testing.T, ctx context.Context, pool *pgxpool.Pool, id string) string {
	t.Helper()
	var lines string
	if err := pool.QueryRow(ctx, `SELECT COALESCE(string_agg(meter||':'||unit||'='||quantity||
		COALESCE('@'||trim_scale(cost_usd)::text,''), ' ' ORDER BY meter), '')
		FROM inference_usage WHERE request_id=$1`, id).Scan(&lines); err != nil {
		t.Fatal(err)
	}
	return lines
}

func TestLedgerHeaderAndMeterLines(t *testing.T) {
	ctx, pool, userID, orgID := ledgerFixture(t)
	repo := NewRepository(pool)
	begin := func(org string) string {
		t.Helper()
		id := uuid.NewString()
		if err := repo.Begin(ctx, inference.LedgerEntry{ID: id, Owner: inference.Owner{UserID: userID, OrganizationID: org},
			Operation: inference.OperationCompletion, Provider: "openrouter", ModelRequested: "fast", StartedAt: time.Now()}); err != nil {
			t.Fatalf("begin: %v", err)
		}
		return id
	}

	// Begin: the header exists, pending, before the provider is called.
	chat := begin(orgID)
	if h := readHeader(t, ctx, pool, chat); h.status != "pending" || h.costState != "unknown" || h.cost != nil ||
		h.completed || h.org == nil || *h.org != orgID || h.epoch != "organization" {
		t.Fatalf("pending header = %+v", h)
	}
	if h := readHeader(t, ctx, pool, begin("org_notmirroredyet")); h.org != nil || h.epoch != "user" {
		t.Fatalf("an unmirrored organization must fall back to user ownership: %+v", h)
	}

	// Finish: header settles and meter lines land in the same transaction.
	usage := inference.Usage{Cost: "0.000015036", Raw: []byte(`{"cost":0.000015036,"prompt_tokens":358}`)}
	usage.Add(inference.MeterInputTokens, inference.UnitToken, 358, "0.000010036")
	usage.Add(inference.MeterOutputTokens, inference.UnitToken, 56, "0.000005")
	usage.Add(inference.MeterReasoningTokens, inference.UnitToken, 12, "")
	usage.Add("web_search", "request", 1, "") // a new kind of usage, no schema change
	if err := repo.Finish(ctx, chat, inference.Outcome{Status: inference.OutcomeOK, Cost: inference.CostReported,
		ProviderRequestID: "gen-" + userID, ModelResolved: "anthropic/claude-haiku-4.5", Usage: usage,
		Duration: 900 * time.Millisecond}); err != nil {
		t.Fatal(err)
	}
	h := readHeader(t, ctx, pool, chat)
	if h.status != "ok" || h.costState != "reported" || *h.cost != "0.000015036" || *h.providerID != "gen-"+userID ||
		h.model != "anthropic/claude-haiku-4.5" || *h.durationMS != 900 || !h.completed ||
		h.report != `{"cost": 0.000015036, "prompt_tokens": 358}` {
		t.Fatalf("settled header = %+v", h)
	}
	if got, want := readMeters(t, ctx, pool, chat),
		"input_tokens:token=358@0.000010036 output_tokens:token=56@0.000005 reasoning_tokens:token=12 web_search:request=1"; got != want {
		t.Fatalf("meters = %q, want %q", got, want)
	}

	// Outcomes are immutable.
	if err := repo.Finish(ctx, chat, inference.Outcome{Status: inference.OutcomeError, Cost: inference.CostNone}); err == nil {
		t.Fatal("a settled request was settled again")
	}

	// Refused before running: cost is a known zero and no usage exists.
	refused := begin("")
	if err := repo.Finish(ctx, refused, inference.Outcome{Status: inference.OutcomeError, Cost: inference.CostNone,
		ErrorCode: "rate_limited", Usage: usage}); err != nil {
		t.Fatal(err)
	}
	if h := readHeader(t, ctx, pool, refused); h.costState != "none" || *h.cost != "0" || h.errorCode != "rate_limited" {
		t.Fatalf("refused header = %+v", h)
	}
	if lines := readMeters(t, ctx, pool, refused); lines != "" {
		t.Fatalf("a refused request consumed nothing, but has meters %q", lines)
	}

	// Cut off: charge unknown (NULL), never a guessed zero.
	cut := begin("")
	if err := repo.Finish(ctx, cut, inference.Outcome{Status: inference.OutcomeCanceled, Cost: inference.CostUnknown,
		ErrorCode: "canceled"}); err != nil {
		t.Fatal(err)
	}
	if h := readHeader(t, ctx, pool, cut); h.status != "canceled" || h.costState != "unknown" || h.cost != nil {
		t.Fatalf("cut-off header = %+v", h)
	}

	// A repeated generation ID cannot be stored twice, but the call still
	// settles with everything else it reported.
	duplicate := begin("")
	if err := repo.Finish(ctx, duplicate, inference.Outcome{Status: inference.OutcomeOK, Cost: inference.CostReported,
		ProviderRequestID: "gen-" + userID, Usage: usage}); err != nil {
		t.Fatalf("a repeated generation ID must not strand the request: %v", err)
	}
	if h := readHeader(t, ctx, pool, duplicate); h.status != "ok" || h.providerID != nil || *h.cost != "0.000015036" ||
		readMeters(t, ctx, pool, duplicate) == "" {
		t.Fatalf("duplicate-id header = %+v", h)
	}

	// Summaries pivot meter lines; unknown charges are counted, not summed as zero.
	summary, err := repo.SummaryFor(ctx, Scope{UserID: userID}, time.Now().Add(-time.Hour), time.Now().Add(time.Hour), "capability")
	if err != nil {
		t.Fatal(err)
	}
	if tt := summary.Totals; tt.Requests != 5 || tt.InputTokens != 716 || tt.OutputTokens != 112 || tt.TotalTokens != 828 ||
		tt.ReasoningTokens != 24 || tt.TotalCostUSD != "0.000030072" || tt.PendingCostRequests != 2 {
		t.Fatalf("summary totals = %+v", tt)
	}
	if err := repo.Begin(ctx, inference.LedgerEntry{ID: uuid.NewString(), Owner: inference.Owner{UserID: userID},
		Operation: "realtime"}); err == nil {
		t.Fatal("unsupported operation accepted")
	}
}
