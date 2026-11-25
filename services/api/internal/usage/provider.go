package usage

import (
	"context"
	"errors"
	"log/slog"
	"strings"
	"time"

	"github.com/exec/api/internal/inference"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

var _ inference.Ledger = (*Repository)(nil)

var errNotPending = errors.New("ledger entry is missing or already settled")

// finishAttempts bounds Finish: the full settlement, then up to two degraded
// ones or one retry after a transient failure.
const (
	finishAttempts   = 3
	finishRetryDelay = 200 * time.Millisecond
)

// Begin enforces the user's limits and writes the pending request header,
// before the provider is called, in one transaction.
//
// The organization is only a billing label: it is stamped when the session
// named one this server knows, otherwise the row is owned by its user alone
// (epoch 'user'), so an organization not yet mirrored from Clerk cannot fail
// the write on its foreign key.
func (r *Repository) Begin(ctx context.Context, entry inference.LedgerEntry) error {
	id, err := uuid.Parse(entry.ID)
	if err != nil {
		return errors.New("ledger entry id must be a UUID")
	}
	if entry.Owner.UserID == "" {
		return errors.New("ledger entry owner is required")
	}
	switch entry.Operation {
	case inference.OperationCompletion, inference.OperationDecision, inference.OperationImage,
		inference.OperationMusic, inference.OperationVoice, inference.OperationSFX, inference.OperationTranscribe:
	default:
		return errors.New("ledger entry operation is not recordable")
	}
	if entry.EstimatedCostUSD != "" && !decimalUSD.MatchString(entry.EstimatedCostUSD) {
		return errors.New("invalid admission reservation")
	}
	tx, err := r.pool.BeginTx(ctx, pgx.TxOptions{})
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if err := admit(ctx, tx, entry); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `
		WITH owner AS (SELECT (SELECT id FROM organizations WHERE id = NULLIF($3, '')) AS organization_id)
		INSERT INTO inference_requests(
			id, user_id, organization_id, ownership_epoch, capability, provider,
			model_requested, status, cost_state, created_at, reserved_cost_usd
		)
		SELECT $1, $2, owner.organization_id,
			CASE WHEN owner.organization_id IS NULL THEN 'user' ELSE 'organization' END,
			$4, $5, $6, 'pending', 'unknown', $7, NULLIF($8, '')::numeric
		FROM owner`,
		id, entry.Owner.UserID, storableText(entry.Owner.OrganizationID, maxLedgerRequestID), string(entry.Operation),
		storableText(entry.Provider, maxLedgerProvider), storableText(entry.ModelRequested, maxLedgerModel),
		entry.StartedAt.UTC(), entry.EstimatedCostUSD,
	); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// Finish settles a pending request exactly once and writes its meter lines in
// the same transaction, so a settled request and its usage never diverge.
//
// It is total: malformed optional details are dropped before any SQL, and if
// the database still refuses the values, the settlement is retried with less
// detail. Only an unreachable database, after one retry, leaves the request
// pending. Settling a request that is not pending is an error: outcomes are
// immutable.
func (r *Repository) Finish(ctx context.Context, id string, outcome inference.Outcome) error {
	requestID, err := uuid.Parse(id)
	if err != nil {
		return errors.New("ledger entry id must be a UUID")
	}
	switch outcome.Status {
	case inference.OutcomeOK, inference.OutcomePartial, inference.OutcomeError, inference.OutcomeCanceled:
	default:
		return errors.New("ledger outcome status is not recordable")
	}
	current := settlementFor(outcome)
	for attempt := 1; ; attempt++ {
		err = r.settle(ctx, requestID, current)
		if err == nil || errors.Is(err, errNotPending) || attempt == finishAttempts {
			break
		}
		if refused(err) {
			next, ok := current.degraded()
			if !ok {
				break
			}
			current = next
			continue
		}
		select {
		case <-time.After(finishRetryDelay):
		case <-ctx.Done():
			return err
		}
	}
	if err == nil && len(current.dropped) > 0 {
		slog.WarnContext(ctx, "inference usage settled without some provider details",
			"entry_id", id, "dropped", strings.Join(current.dropped, ", "))
	}
	return err
}

func (r *Repository) settle(ctx context.Context, requestID uuid.UUID, s settlement) error {
	tx, err := r.pool.BeginTx(ctx, pgx.TxOptions{})
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	var userID string
	if err := tx.QueryRow(ctx, `SELECT user_id FROM inference_requests WHERE id = $1`, requestID).Scan(&userID); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return errNotPending
		}
		return err
	}
	if err := lockInferenceUser(ctx, tx, userID); err != nil {
		return err
	}
	tag, err := tx.Exec(ctx, `
		UPDATE inference_requests SET
			status = $2, provider_request_id = NULLIF($3, ''), model_resolved = $4, error_code = $5,
			cost_state = $6, cost_usd = $7::numeric, provider_report = $8::jsonb,
			duration_ms = $9::bigint, completed_at = created_at + $9::bigint * interval '1 millisecond'
		WHERE id = $1 AND status = 'pending'`,
		requestID, s.status, s.providerRequestID, s.modelResolved, s.errorCode, s.costState, s.cost, s.report, s.durationMS,
	)
	if err != nil {
		return err
	}
	if tag.RowsAffected() != 1 {
		return errNotPending
	}
	if err := insertMeters(ctx, tx, requestID, s.meters); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// refused reports a deterministic rejection of the values themselves (data
// exception or integrity violation), which retrying unchanged cannot fix.
func refused(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && (strings.HasPrefix(pgErr.Code, "22") || strings.HasPrefix(pgErr.Code, "23"))
}
