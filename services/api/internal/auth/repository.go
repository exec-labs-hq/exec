package auth

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

var ErrNotFound = errors.New("auth record not found")

type Repository struct{ pool *pgxpool.Pool }

func NewRepository(pool *pgxpool.Pool) *Repository              { return &Repository{pool: pool} }
func (r *Repository) Begin(ctx context.Context) (pgx.Tx, error) { return r.pool.Begin(ctx) }

func (r *Repository) FindIdentityForUpdate(ctx context.Context, tx pgx.Tx, provider, issuer, subject string) (Identity, error) {
	var v Identity
	err := tx.QueryRow(ctx, `SELECT id,user_id,provider,issuer,provider_subject,provider_email,created_at,updated_at
		FROM auth_identities WHERE provider=$1 AND issuer=$2 AND provider_subject=$3 FOR UPDATE`,
		provider, issuer, subject).Scan(&v.ID, &v.UserID, &v.Provider, &v.Issuer, &v.ProviderSubject,
		&v.ProviderEmail, &v.CreatedAt, &v.UpdatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return Identity{}, ErrNotFound
	}
	return v, err
}

func (r *Repository) CreateIdentity(ctx context.Context, tx pgx.Tx, v Identity) error {
	_, err := tx.Exec(ctx, `INSERT INTO auth_identities
		(id,user_id,provider,issuer,provider_subject,provider_email,created_at,updated_at)
		VALUES($1,$2,$3,$4,$5,$6,$7,$7)`, v.ID, v.UserID, v.Provider, v.Issuer,
		v.ProviderSubject, v.ProviderEmail, v.CreatedAt)
	return err
}

func (r *Repository) CreateLoginCode(ctx context.Context, tx pgx.Tx, v LoginCode) error {
	_, err := tx.Exec(ctx, `INSERT INTO auth_login_codes(id,user_id,code_hash,expires_at,created_at)
		VALUES($1,$2,$3,$4,$5)`, v.ID, v.UserID, v.CodeHash, v.ExpiresAt, v.CreatedAt)
	return err
}

func (r *Repository) ConsumeLoginCode(ctx context.Context, tx pgx.Tx, hash []byte, now time.Time) (uuid.UUID, error) {
	var id, userID uuid.UUID
	var expires time.Time
	var consumed *time.Time
	err := tx.QueryRow(ctx, `SELECT id,user_id,expires_at,consumed_at FROM auth_login_codes
		WHERE code_hash=$1 FOR UPDATE`, hash).Scan(&id, &userID, &expires, &consumed)
	if errors.Is(err, pgx.ErrNoRows) || err == nil && (consumed != nil || !now.Before(expires)) {
		return uuid.Nil, ErrNotFound
	}
	if err != nil {
		return uuid.Nil, err
	}
	result, err := tx.Exec(ctx, `UPDATE auth_login_codes SET consumed_at=$2 WHERE id=$1 AND consumed_at IS NULL`, id, now)
	if err != nil || result.RowsAffected() != 1 {
		return uuid.Nil, ErrNotFound
	}
	return userID, nil
}

func (r *Repository) CreateSession(ctx context.Context, tx pgx.Tx, v Session) error {
	_, err := tx.Exec(ctx, `INSERT INTO auth_sessions
		(id,user_id,refresh_token_hash,device_id,device_name,refresh_expires_at,absolute_expires_at,last_used_at,created_at,updated_at)
		VALUES($1,$2,$3,$4,$5,$6,$7,$8,$8,$8)`, v.ID, v.UserID, v.RefreshTokenHash,
		v.DeviceID, v.DeviceName, v.RefreshExpiresAt, v.AbsoluteExpiresAt, v.CreatedAt)
	return err
}

func (r *Repository) GetSessionForUpdate(ctx context.Context, tx pgx.Tx, id uuid.UUID) (Session, error) {
	var v Session
	err := tx.QueryRow(ctx, `SELECT id,user_id,refresh_token_hash,previous_refresh_token_hash,
		previous_refresh_valid_until,rotation_counter,device_id,device_name,refresh_expires_at,
		absolute_expires_at,last_used_at,revoked_at,created_at,updated_at
		FROM auth_sessions WHERE id=$1 FOR UPDATE`, id).Scan(&v.ID, &v.UserID, &v.RefreshTokenHash,
		&v.PreviousRefreshTokenHash, &v.PreviousRefreshValidUntil, &v.RotationCounter, &v.DeviceID,
		&v.DeviceName, &v.RefreshExpiresAt, &v.AbsoluteExpiresAt, &v.LastUsedAt, &v.RevokedAt,
		&v.CreatedAt, &v.UpdatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return Session{}, ErrNotFound
	}
	return v, err
}

func (r *Repository) RotateSession(ctx context.Context, tx pgx.Tx, id uuid.UUID, current, previous []byte, previousUntil, refreshUntil, now time.Time) error {
	_, err := tx.Exec(ctx, `UPDATE auth_sessions SET refresh_token_hash=$2,
		previous_refresh_token_hash=$3,previous_refresh_valid_until=$4,rotation_counter=rotation_counter+1,
		refresh_expires_at=$5,last_used_at=$6,updated_at=$6 WHERE id=$1`,
		id, current, previous, previousUntil, refreshUntil, now)
	return err
}

func (r *Repository) RevokeSessionWith(ctx context.Context, q interface {
	Exec(context.Context, string, ...any) (pgconn.CommandTag, error)
}, id uuid.UUID, now time.Time) error {
	_, err := q.Exec(ctx, `UPDATE auth_sessions SET revoked_at=COALESCE(revoked_at,$2),updated_at=$2 WHERE id=$1`, id, now)
	return err
}
func (r *Repository) RevokeSession(ctx context.Context, id uuid.UUID, now time.Time) error {
	return r.RevokeSessionWith(ctx, r.pool, id, now)
}
