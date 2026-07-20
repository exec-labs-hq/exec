package users

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

var (
	ErrNotFound      = errors.New("user not found")
	ErrEmailConflict = errors.New("active email already exists")
)

type DBTX interface {
	Exec(context.Context, string, ...any) (pgconn.CommandTag, error)
	QueryRow(context.Context, string, ...any) pgx.Row
}

// Repository keeps SQL explicit; auth transactions can use the same methods
// with a pgx.Tx, while ordinary reads use the pool.
type Repository struct{ pool *pgxpool.Pool }

func NewRepository(pool *pgxpool.Pool) *Repository { return &Repository{pool: pool} }

const userColumns = `id,email,email_verified,display_name,given_name,family_name,avatar_url,locale,status,last_login_at,created_at,updated_at,deleted_at`

func scanUser(row pgx.Row) (User, error) {
	var u User
	err := row.Scan(&u.ID, &u.Email, &u.EmailVerified, &u.DisplayName, &u.GivenName,
		&u.FamilyName, &u.AvatarURL, &u.Locale, &u.Status, &u.LastLoginAt,
		&u.CreatedAt, &u.UpdatedAt, &u.DeletedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return User{}, ErrNotFound
	}
	return u, err
}

func (r *Repository) Create(ctx context.Context, q DBTX, p CreateParams, now time.Time) (User, error) {
	p.Email = strings.ToLower(strings.TrimSpace(p.Email))
	return scanUser(q.QueryRow(ctx, `INSERT INTO users
		(id,email,email_verified,display_name,given_name,family_name,avatar_url,locale,status,last_login_at,created_at,updated_at)
		VALUES($1,$2,$3,$4,$5,$6,$7,$8,'active',$9,$9,$9) RETURNING `+userColumns,
		p.ID, p.Email, p.EmailVerified, p.DisplayName, p.GivenName, p.FamilyName, p.AvatarURL, p.Locale, now))
}

func (r *Repository) GetActiveByID(ctx context.Context, id uuid.UUID) (User, error) {
	return r.GetActiveByIDWith(ctx, r.pool, id)
}

func (r *Repository) GetActiveByIDWith(ctx context.Context, q DBTX, id uuid.UUID) (User, error) {
	return scanUser(q.QueryRow(ctx, `SELECT `+userColumns+` FROM users WHERE id=$1 AND status='active' AND deleted_at IS NULL`, id))
}

func (r *Repository) UpdateProviderOwned(ctx context.Context, q DBTX, id uuid.UUID, p ProviderProfile, now time.Time) (User, error) {
	return scanUser(q.QueryRow(ctx, `UPDATE users SET email=$2,email_verified=$3,given_name=$4,family_name=$5,
		avatar_url=$6,last_login_at=$7,updated_at=$7 WHERE id=$1 AND status='active' RETURNING `+userColumns,
		id, strings.ToLower(strings.TrimSpace(p.Email)), p.EmailVerified, p.GivenName, p.FamilyName, p.AvatarURL, now))
}

func (r *Repository) UpdateOwnedProfile(ctx context.Context, id uuid.UUID, p OwnedProfilePatch, now time.Time) (User, error) {
	return scanUser(r.pool.QueryRow(ctx, `UPDATE users SET
		display_name=COALESCE($2,display_name),locale=COALESCE($3,locale),updated_at=$4
		WHERE id=$1 AND status='active' RETURNING `+userColumns, id, p.DisplayName, p.Locale, now))
}

func (r *Repository) SoftDeleteAndRevoke(ctx context.Context, id uuid.UUID, now time.Time) error {
	tx, err := r.pool.BeginTx(ctx, pgx.TxOptions{})
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	_, err = tx.Exec(ctx, `UPDATE users SET status='deleted',deleted_at=COALESCE(deleted_at,$2),updated_at=$2
		WHERE id=$1 AND status IN ('active','deleted')`, id, now)
	if err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `UPDATE auth_sessions SET revoked_at=COALESCE(revoked_at,$2),updated_at=$2 WHERE user_id=$1`, id, now)
	if err != nil {
		return err
	}
	return tx.Commit(ctx)
}
