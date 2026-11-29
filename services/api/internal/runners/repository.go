package runners

import (
	"context"
	"crypto/subtle"
	"errors"
	"hash/fnv"
	"time"

	"github.com/exec/api/internal/db"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const runnerLockNamespace int32 = 0x524e // "RN"

// Store abstracts durable enrollment and challenge persistence.
type Store interface {
	CreateEnrollment(ctx context.Context, p CreateEnrollmentParams) (EnrollmentRecord, error)
	ListEnrollments(ctx context.Context, userID string) ([]EnrollmentSummary, error)
	RevokeEnrollment(ctx context.Context, userID, enrollmentID string, reason *string, now time.Time) (time.Time, error)
	CreateChallenge(ctx context.Context, ch ChallengeRecord, runnerInstanceID string) error
	ConsumeChallengeAndMintLease(ctx context.Context, p ConsumeChallengeParams) (Lease, error)
	FindActiveLease(ctx context.Context, leaseTokenSHA256 string, now time.Time) (Lease, error)
}

// Repository is the explicit pgx persistence layer for SSH runner enrollments.
type Repository struct{ pool *pgxpool.Pool }

func NewRepository(pool *pgxpool.Pool) *Repository { return &Repository{pool: pool} }

func (r *Repository) inTx(ctx context.Context, fn func(db.Querier) error) error {
	if r == nil || r.pool == nil {
		return ErrUnavailable
	}
	tx, err := r.pool.BeginTx(ctx, pgx.TxOptions{})
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if err := fn(tx); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func instanceLockKey(userID, runnerInstanceID string) int32 {
	h := fnv.New32a()
	_, _ = h.Write([]byte(userID + "\x00" + runnerInstanceID))
	return int32(h.Sum32()) //nolint:gosec // intentional fold into int32 advisory lock key
}

func (r *Repository) CreateEnrollment(ctx context.Context, p CreateEnrollmentParams) (EnrollmentRecord, error) {
	var out EnrollmentRecord
	err := r.inTx(ctx, func(tx db.Querier) error {
		if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock($1, $2)`, runnerLockNamespace, instanceLockKey(p.UserID, p.RunnerInstanceID)); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO users (id) VALUES ($1) ON CONFLICT (id) DO NOTHING`, p.UserID); err != nil {
			return err
		}
		var userActive bool
		if err := tx.QueryRow(ctx, `SELECT deleted_at IS NULL FROM users WHERE id = $1`, p.UserID).Scan(&userActive); err != nil {
			return err
		}
		if !userActive {
			return ErrUnauthorized
		}
		if _, err := tx.Exec(ctx,
			`UPDATE runner_enrollments SET revoked_at = $3, revoke_reason = 'superseded',
			 claim_code_sha256 = NULL, lease_token_sha256 = NULL, lease_expires_at = NULL, updated_at = $3
			 WHERE user_id = $1 AND runner_instance_id = $2 AND revoked_at IS NULL`,
			p.UserID, p.RunnerInstanceID, p.Now); err != nil {
			return err
		}
		var nextGen int64
		if err := tx.QueryRow(ctx,
			`SELECT COALESCE(MAX(identity_generation), 0) + 1 FROM runner_enrollments WHERE user_id = $1 AND runner_instance_id = $2`,
			p.UserID, p.RunnerInstanceID).Scan(&nextGen); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx,
			`INSERT INTO runner_enrollments (id, user_id, organization_id, host_id, runner_instance_id,
			 public_key_ed25519, key_fingerprint, bootstrap_challenge_sha256, claim_code_sha256,
			 claim_expires_at, identity_generation, created_at, updated_at)
			 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $12)`,
			p.ID, p.UserID, p.OrganizationID, p.HostID, p.RunnerInstanceID, p.PublicKey,
			p.KeyFingerprint, p.BootstrapChallengeSHA256, p.ClaimCodeSHA256, p.ClaimExpiresAt, nextGen, p.Now); err != nil {
			return err
		}
		out = EnrollmentRecord{
			ID: p.ID, UserID: p.UserID, OrganizationID: p.OrganizationID, HostID: p.HostID,
			RunnerInstanceID: p.RunnerInstanceID, KeyFingerprint: p.KeyFingerprint,
			ClaimExpiresAt: p.ClaimExpiresAt, IdentityGeneration: nextGen, UserActive: true,
		}
		return nil
	})
	return out, err
}

func (r *Repository) ListEnrollments(ctx context.Context, userID string) ([]EnrollmentSummary, error) {
	if r == nil || r.pool == nil {
		return nil, ErrUnavailable
	}
	rows, err := r.pool.Query(ctx,
		`SELECT id, host_id, runner_instance_id, organization_id, key_fingerprint, identity_generation,
		        claim_expires_at, claimed_at, lease_expires_at, revoked_at, revoke_reason, created_at, updated_at
		 FROM runner_enrollments WHERE user_id = $1 ORDER BY created_at DESC, id DESC LIMIT 200`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []EnrollmentSummary{}
	for rows.Next() {
		var s EnrollmentSummary
		var claimExp, created, updated time.Time
		var claimed, leaseExp, revoked *time.Time
		if err := rows.Scan(&s.EnrollmentID, &s.HostID, &s.RunnerInstanceID, &s.OrganizationID, &s.KeyFingerprint,
			&s.IdentityGeneration, &claimExp, &claimed, &leaseExp, &revoked, &s.RevokeReason, &created, &updated); err != nil {
			return nil, err
		}
		s.ClaimExpiresAtMs, s.CreatedAtMs, s.UpdatedAtMs = claimExp.UnixMilli(), created.UnixMilli(), updated.UnixMilli()
		s.ClaimedAtMs, s.LeaseExpiresAtMs, s.RevokedAtMs = timeToMillisPtr(claimed), timeToMillisPtr(leaseExp), timeToMillisPtr(revoked)
		items = append(items, s)
	}
	return items, rows.Err()
}

func (r *Repository) RevokeEnrollment(ctx context.Context, userID, enrollmentID string, reason *string, now time.Time) (time.Time, error) {
	if r == nil || r.pool == nil {
		return time.Time{}, ErrUnavailable
	}
	var revokedAt time.Time
	err := r.pool.QueryRow(ctx,
		`UPDATE runner_enrollments SET revoked_at = COALESCE(revoked_at, $3), revoke_reason = COALESCE(revoke_reason, $4),
		 claim_code_sha256 = NULL, lease_token_sha256 = NULL, lease_expires_at = NULL, updated_at = $3
		 WHERE id = $1 AND user_id = $2 RETURNING revoked_at`,
		enrollmentID, userID, now, reason).Scan(&revokedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return time.Time{}, ErrNotFound
	}
	return revokedAt, err
}

func (r *Repository) ConsumeChallengeAndMintLease(ctx context.Context, p ConsumeChallengeParams) (Lease, error) {
	var lease Lease
	err := r.inTx(ctx, func(tx db.Querier) error {
		enr := EnrollmentRecord{ID: p.EnrollmentID}
		err := tx.QueryRow(ctx,
			`SELECT e.user_id, e.organization_id, e.runner_instance_id, e.public_key_ed25519,
			        e.claim_code_sha256, e.claim_expires_at, e.claimed_at, e.identity_generation, e.revoked_at, (u.deleted_at IS NULL)
			 FROM runner_enrollments e JOIN users u ON u.id = e.user_id WHERE e.id = $1 FOR UPDATE OF e`,
			p.EnrollmentID).Scan(&enr.UserID, &enr.OrganizationID, &enr.RunnerInstanceID, &enr.PublicKey,
			&enr.ClaimCodeSHA256, &enr.ClaimExpiresAt, &enr.ClaimedAt, &enr.IdentityGeneration, &enr.RevokedAt, &enr.UserActive)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrUnauthorized
		}
		if err != nil {
			return err
		}
		ch := ChallengeRecord{ID: p.ChallengeID}
		err = tx.QueryRow(ctx,
			`SELECT enrollment_id, purpose, nonce, expires_at, consumed_at FROM runner_challenges WHERE id = $1 FOR UPDATE`,
			p.ChallengeID).Scan(&ch.EnrollmentID, &ch.Purpose, &ch.Nonce, &ch.ExpiresAt, &ch.ConsumedAt)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrUnauthorized
		} else if err != nil {
			return err
		}
		if err := VerifyChallengeConsumption(enr, ch, p); err != nil {
			return err
		}
		if tag, err := tx.Exec(ctx, `UPDATE runner_challenges SET consumed_at = $2 WHERE id = $1 AND consumed_at IS NULL`, p.ChallengeID, p.Now); err != nil {
			return err
		} else if tag.RowsAffected() != 1 {
			return ErrUnauthorized
		}
		query := `UPDATE runner_enrollments SET lease_token_sha256 = $2, lease_expires_at = $3, updated_at = $4 WHERE id = $1 AND claimed_at IS NOT NULL AND revoked_at IS NULL`
		if p.Purpose == PurposeClaim {
			query = `UPDATE runner_enrollments SET claimed_at = $4, claim_code_sha256 = NULL, lease_token_sha256 = $2, lease_expires_at = $3, updated_at = $4 WHERE id = $1 AND claimed_at IS NULL AND revoked_at IS NULL`
		}
		if tag, err := tx.Exec(ctx, query, p.EnrollmentID, p.LeaseTokenSHA256, p.LeaseExpiresAt, p.Now); err != nil {
			return err
		} else if tag.RowsAffected() != 1 {
			return ErrUnauthorized
		}
		lease = buildLease(p.EnrollmentID, enr.UserID, enr.OrganizationID, enr.IdentityGeneration, p.LeaseExpiresAt)
		return nil
	})
	return lease, err
}

func (r *Repository) FindActiveLease(ctx context.Context, leaseTokenSHA256 string, now time.Time) (Lease, error) {
	if r == nil || r.pool == nil {
		return Lease{}, ErrUnavailable
	}
	var id, userID, storedHash string
	var orgID *string
	var gen int64
	var expiresAt time.Time
	err := r.pool.QueryRow(ctx,
		`SELECT e.id, e.user_id, e.organization_id, e.identity_generation, e.lease_token_sha256, e.lease_expires_at
		 FROM runner_enrollments e JOIN users u ON u.id = e.user_id
		 WHERE e.lease_token_sha256 = $1 AND e.revoked_at IS NULL AND e.claimed_at IS NOT NULL AND e.lease_expires_at > $2 AND u.deleted_at IS NULL`,
		leaseTokenSHA256, now).Scan(&id, &userID, &orgID, &gen, &storedHash, &expiresAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return Lease{}, ErrUnauthorized
	}
	if err != nil {
		return Lease{}, err
	}
	if subtle.ConstantTimeCompare([]byte(storedHash), []byte(leaseTokenSHA256)) != 1 || !expiresAt.After(now) {
		return Lease{}, ErrUnauthorized
	}
	return buildLease(id, userID, orgID, gen, expiresAt), nil
}
