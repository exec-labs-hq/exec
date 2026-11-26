package usage

import (
	"context"
	"time"

	"github.com/exec/api/internal/inference"
	"github.com/jackc/pgx/v5"
)

// orphanAfter is when a pending entry is provably abandoned: no call outlives
// inference.MaxCallDuration, so the process that owned it died mid-call.
const orphanAfter = inference.MaxCallDuration + time.Minute

// concurrencyRetryAfter is the hint given when a user has too many calls in
// flight. Calls end at unpredictable times, so this is a polite poll interval.
const concurrencyRetryAfter = 5 * time.Second

// admit runs inside Begin's transaction. It takes a per-user transaction lock,
// so one user's concurrent Begins and Finishes, on any server instance, are
// ordered around the budget snapshot. Under that lock it settles the user's
// orphaned entries, then checks the entry against its limits.
//
// Only gateway calls count: realtime rows are reported by the desktop after
// the fact and are never in flight here. Spend counts reported costs, while
// pending and unknown-cost rows retain their admission reservation
// (reserved_cost_usd) in the rolling 24h window. Uncharged refusals ('none')
// record zero and release their reservation.
func admit(ctx context.Context, tx pgx.Tx, entry inference.LedgerEntry) error {
	if err := lockInferenceUser(ctx, tx, entry.Owner.UserID); err != nil {
		return err
	}
	now := entry.StartedAt.UTC()
	if _, err := tx.Exec(ctx, `
		UPDATE inference_requests SET status = 'error', error_code = 'abandoned'
		WHERE user_id = $1 AND status = 'pending' AND created_at < $2`,
		entry.Owner.UserID, now.Add(-orphanAfter)); err != nil {
		return err
	}
	limits := entry.Limits
	if limits == (inference.Limits{}) {
		return nil
	}
	var inFlight, lastMinute int
	var oldestInMinute *time.Time
	var exposure string
	if err := tx.QueryRow(ctx, `
		SELECT count(*) FILTER (WHERE status = 'pending'),
			count(*) FILTER (WHERE created_at > $2::timestamptz - interval '1 minute'),
			min(created_at) FILTER (WHERE created_at > $2::timestamptz - interval '1 minute'),
			COALESCE(sum(CASE WHEN status = 'pending' OR cost_state = 'unknown' THEN COALESCE(reserved_cost_usd, 0) ELSE COALESCE(cost_usd, 0) END), 0)::text
		FROM inference_requests
		WHERE user_id = $1 AND capability IN ('completion', 'decision', 'image', 'music', 'voice', 'sfx', 'transcribe')
			AND created_at > $2::timestamptz - interval '24 hours'`,
		entry.Owner.UserID, now).Scan(&inFlight, &lastMinute, &oldestInMinute, &exposure); err != nil {
		return err
	}
	overBudget, err := budgetExceeded(exposure, entry.EstimatedCostUSD, limits.DailyBudgetUSD)
	if err != nil {
		return err
	}
	switch {
	case overBudget:
		return &inference.Error{Kind: inference.KindQuotaExceeded, Provider: entry.Provider}
	case limits.MaxConcurrent > 0 && inFlight >= limits.MaxConcurrent:
		return &inference.Error{Kind: inference.KindRateLimited, Provider: entry.Provider, RetryAfter: concurrencyRetryAfter}
	case limits.MaxPerMinute > 0 && lastMinute >= limits.MaxPerMinute:
		// The oldest call in the window is the next to leave it.
		retryAfter := time.Second
		if oldestInMinute != nil {
			retryAfter = max(oldestInMinute.Add(time.Minute).Sub(now), time.Second)
		}
		return &inference.Error{Kind: inference.KindRateLimited, Provider: entry.Provider, RetryAfter: retryAfter}
	}
	return nil
}

func lockInferenceUser(ctx context.Context, tx pgx.Tx, userID string) error {
	_, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended('inference_user:' || $1, 0))`, userID)
	return err
}
