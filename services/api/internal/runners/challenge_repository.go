package runners

import (
	"context"
	"crypto/subtle"
	"errors"
	"time"

	"github.com/exec/api/internal/db"
	"github.com/jackc/pgx/v5"
)

const challengeOwnerLockNamespace int32 = 0x5243

const (
	maxActiveChallengesPerEnrollment = 8
	maxActiveChallengesPerOwner      = 64
	challengePruneBatch              = 256
)

func (r *Repository) CreateChallenge(ctx context.Context, ch ChallengeRecord, runnerInstanceID string) error {
	var atCapacity bool
	err := r.inTx(ctx, func(tx db.Querier) error {
		var userID, storedInstance string
		var revokedAt *time.Time
		var userActive bool
		err := tx.QueryRow(ctx,
			`SELECT e.user_id, e.runner_instance_id, e.revoked_at, (u.deleted_at IS NULL)
			 FROM runner_enrollments e JOIN users u ON u.id = e.user_id
			 WHERE e.id = $1 FOR NO KEY UPDATE OF e`, ch.EnrollmentID).
			Scan(&userID, &storedInstance, &revokedAt, &userActive)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrUnauthorized
		}
		if err != nil {
			return err
		}
		if !userActive || subtle.ConstantTimeCompare([]byte(storedInstance), []byte(runnerInstanceID)) != 1 {
			return ErrUnauthorized
		}
		if revokedAt != nil {
			if ch.Purpose == PurposeRenew {
				return ErrRevoked
			}
			return ErrUnauthorized
		}
		// Concurrent requests across one owner's enrollments share a cap.
		if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock($1, $2)`,
			challengeOwnerLockNamespace, instanceLockKey(userID, "")); err != nil {
			return err
		}
		if err := pruneChallenges(ctx, tx, ch.CreatedAt); err != nil {
			return err
		}
		var enrollmentCount, ownerCount int
		err = tx.QueryRow(ctx, `
			SELECT COUNT(*) FILTER (WHERE e.id = $1), COUNT(*)
			FROM runner_challenges c JOIN runner_enrollments e ON e.id = c.enrollment_id
			WHERE e.user_id = $2 AND e.revoked_at IS NULL AND c.consumed_at IS NULL AND c.expires_at > $3`,
			ch.EnrollmentID, userID, ch.CreatedAt).Scan(&enrollmentCount, &ownerCount)
		if err != nil {
			return err
		}
		if enrollmentCount >= maxActiveChallengesPerEnrollment || ownerCount >= maxActiveChallengesPerOwner {
			atCapacity = true
			return nil // Commit pruning even when this challenge has to wait.
		}
		_, err = tx.Exec(ctx,
			`INSERT INTO runner_challenges (id, enrollment_id, purpose, nonce, expires_at, created_at)
			 VALUES ($1, $2, $3, $4, $5, $6)`,
			ch.ID, ch.EnrollmentID, ch.Purpose, ch.Nonce, ch.ExpiresAt, ch.CreatedAt)
		return err
	})
	if err == nil && atCapacity {
		return ErrConflict
	}
	return err
}

func pruneChallenges(ctx context.Context, tx db.Querier, now time.Time) error {
	// Keep each pass bounded and skip rows held by a concurrent claim or renewal.
	if _, err := tx.Exec(ctx, `
		DELETE FROM runner_challenges WHERE id IN (
			SELECT id FROM runner_challenges WHERE expires_at <= $1
			ORDER BY expires_at, id LIMIT $2 FOR UPDATE SKIP LOCKED
		)`, now, challengePruneBatch); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, `
		DELETE FROM runner_challenges WHERE id IN (
			SELECT id FROM runner_challenges WHERE consumed_at IS NOT NULL
			ORDER BY consumed_at, id LIMIT $1 FOR UPDATE SKIP LOCKED
		)`, challengePruneBatch)
	return err
}
