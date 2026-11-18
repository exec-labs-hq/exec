package usage

import (
	"context"
	"errors"

	"github.com/exec/api/internal/inference"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

var _ inference.IdempotencyStore = (*Repository)(nil)

var errClaimLost = errors.New("idempotency claim was taken over or already settled")

const (
	claimAttempts = 3
	// pruneBatch bounds the expired rows one Claim removes, so cleanup is
	// amortized across calls and never a long transaction.
	pruneBatch = 50
)

// Claim acquires (user, key) or reports why it cannot, in one transaction.
//
// The insert either wins the key or conflicts with the existing row, which is
// then read under a row lock so concurrent attempts are decided one at a time.
// Time comes from the database, so every API instance agrees on a lease.
func (r *Repository) Claim(ctx context.Context, owner inference.Owner, key, digest string) (inference.Claim, error) {
	if owner.UserID == "" {
		return inference.Claim{}, errors.New("idempotency owner is required")
	}
	for attempt := 0; attempt < claimAttempts; attempt++ {
		claim, retry, err := r.claimOnce(ctx, owner.UserID, key, digest)
		if err != nil || !retry {
			return claim, err
		}
	}
	return inference.Claim{}, errors.New("idempotency claim kept racing with a release")
}

func (r *Repository) claimOnce(ctx context.Context, userID, key, digest string) (claim inference.Claim, retry bool, err error) {
	tx, err := r.pool.BeginTx(ctx, pgx.TxOptions{})
	if err != nil {
		return inference.Claim{}, false, err
	}
	defer tx.Rollback(ctx)
	if err := pruneExpired(ctx, tx); err != nil {
		return inference.Claim{}, false, err
	}
	token := uuid.New()
	tag, err := tx.Exec(ctx, `
		INSERT INTO inference_idempotency(user_id, idempotency_key, request_digest, claim_id, state, claimed_at, expires_at)
		VALUES ($1, $2, $3, $4, 'pending', now(), now() + $5::bigint * interval '1 millisecond')
		ON CONFLICT DO NOTHING`,
		userID, key, digest, token, inference.IdempotencyRetention.Milliseconds())
	if err != nil {
		return inference.Claim{}, false, err
	}
	if tag.RowsAffected() == 1 {
		return acquired(ctx, tx, token)
	}
	var (
		storedDigest, state  string
		response             *string
		expired, leaseLapsed bool
	)
	err = tx.QueryRow(ctx, `
		SELECT request_digest, state, response::text,
			expires_at <= now(), claimed_at + $3::bigint * interval '1 millisecond' <= now()
		FROM inference_idempotency
		WHERE user_id = $1 AND idempotency_key = $2
		FOR UPDATE`, userID, key, inference.IdempotencyLease.Milliseconds()).
		Scan(&storedDigest, &state, &response, &expired, &leaseLapsed)
	if errors.Is(err, pgx.ErrNoRows) {
		return inference.Claim{}, true, nil // released between the insert and the read
	}
	if err != nil {
		return inference.Claim{}, false, err
	}
	switch {
	case expired:
		// Only an expired record is taken over. Delete and re-insert under the row lock
		// so ON DELETE CASCADE purges any media_blobs rows belonging to the expired claim.
		if _, err := tx.Exec(ctx, `
			DELETE FROM inference_idempotency WHERE user_id = $1 AND idempotency_key = $2`,
			userID, key); err != nil {
			return inference.Claim{}, false, err
		}
		if _, err := tx.Exec(ctx, `
			INSERT INTO inference_idempotency(user_id, idempotency_key, request_digest, claim_id, state, claimed_at, expires_at)
			VALUES ($1, $2, $3, $4, 'pending', now(), now() + $5::bigint * interval '1 millisecond')`,
			userID, key, digest, token, inference.IdempotencyRetention.Milliseconds()); err != nil {
			return inference.Claim{}, false, err
		}
		return acquired(ctx, tx, token)
	case storedDigest != digest:
		return inference.Claim{State: inference.ClaimMismatch}, false, nil
	case state == "completed" && response != nil:
		return inference.Claim{State: inference.ClaimReplay, Response: []byte(*response)}, false, nil
	case state == "unknown" || leaseLapsed:
		// An attempt that may have been bought and has no recorded answer:
		// either it said so, or its server died and its lease ran out.
		return inference.Claim{State: inference.ClaimOutcomeUnknown}, false, nil
	default:
		return inference.Claim{State: inference.ClaimInProgress}, false, nil
	}
}

func acquired(ctx context.Context, tx pgx.Tx, token uuid.UUID) (inference.Claim, bool, error) {
	if err := tx.Commit(ctx); err != nil {
		return inference.Claim{}, false, err
	}
	return inference.Claim{State: inference.ClaimAcquired, Token: token.String()}, false, nil
}

// pruneExpired removes a bounded batch of expired rows. SKIP LOCKED keeps it
// from waiting on rows another Claim is deciding.
func pruneExpired(ctx context.Context, tx pgx.Tx) error {
	_, err := tx.Exec(ctx, `
		DELETE FROM inference_idempotency WHERE (user_id, idempotency_key) IN (
			SELECT user_id, idempotency_key FROM inference_idempotency
			WHERE expires_at <= now() ORDER BY expires_at LIMIT $1 FOR UPDATE SKIP LOCKED)`, pruneBatch)
	return err
}

// Complete records the paid answer. Only the holder of the claim may write it,
// and it may do so while the claim is pending or outcome-unknown: a late answer
// from the original attempt is the best evidence there is.
func (r *Repository) Complete(ctx context.Context, owner inference.Owner, key, token string, response []byte) error {
	claim, err := uuid.Parse(token)
	if err != nil {
		return errors.New("idempotency token must be a UUID")
	}
	tag, err := r.pool.Exec(ctx, `
		UPDATE inference_idempotency SET state = 'completed', response = $4::jsonb, completed_at = now()
		WHERE user_id = $1 AND idempotency_key = $2 AND claim_id = $3 AND state IN ('pending', 'unknown')`,
		owner.UserID, key, claim, string(response))
	if err != nil {
		return err
	}
	if tag.RowsAffected() != 1 {
		return errClaimLost
	}
	return nil
}

// Release drops a pending claim. A claim that is gone or no longer ours is not
// an error: the goal, that this attempt holds nothing, already holds.
func (r *Repository) Release(ctx context.Context, owner inference.Owner, key, token string) error {
	claim, err := uuid.Parse(token)
	if err != nil {
		return errors.New("idempotency token must be a UUID")
	}
	_, err = r.pool.Exec(ctx, `
		DELETE FROM inference_idempotency
		WHERE user_id = $1 AND idempotency_key = $2 AND claim_id = $3 AND state = 'pending'`,
		owner.UserID, key, claim)
	return err
}

// MarkUnknown keeps a pending claim as outcome-unknown. A claim that is gone or
// no longer ours is left alone.
func (r *Repository) MarkUnknown(ctx context.Context, owner inference.Owner, key, token string) error {
	claim, err := uuid.Parse(token)
	if err != nil {
		return errors.New("idempotency token must be a UUID")
	}
	_, err = r.pool.Exec(ctx, `
		UPDATE inference_idempotency SET state = 'unknown'
		WHERE user_id = $1 AND idempotency_key = $2 AND claim_id = $3 AND state = 'pending'`,
		owner.UserID, key, claim)
	return err
}
