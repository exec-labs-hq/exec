package users

import (
	"context"
	"strings"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

type Repository struct{ pool *pgxpool.Pool }

func NewRepository(pool *pgxpool.Pool) *Repository { return &Repository{pool: pool} }

// UpsertFromClaims ensures a verified Clerk subject has a local FK target even
// if its webhook is delayed. It deliberately does not overwrite profile fields
// because the standard session claims do not contain Clerk's canonical email
// and profile data; the verified webhook remains authoritative for those. An
// existing row is never changed, including when Clerk has soft-deleted it.
func (r *Repository) UpsertFromClaims(ctx context.Context, userID string) error {
	_, err := r.pool.Exec(ctx, `INSERT INTO users(id) VALUES($1)
		ON CONFLICT (id) DO NOTHING`, strings.TrimSpace(userID))
	return err
}

type executor interface {
	Exec(context.Context, string, ...any) (pgconn.CommandTag, error)
}

// Upsert writes the mirrored profile through any executor, so the verified
// webhook processor can commit it inside the same transaction that claims the
// delivery ID.
func Upsert(ctx context.Context, db executor, user User) error { return upsert(ctx, db, user) }

// MarkDeleted soft-deletes a mirrored user. Local rows that reference the user
// keep their foreign key, so history is preserved.
func MarkDeleted(ctx context.Context, db executor, userID string) error {
	_, err := db.Exec(ctx, `UPDATE users SET deleted_at=COALESCE(deleted_at,now()),updated_at=now() WHERE id=$1`,
		strings.TrimSpace(userID))
	return err
}

// EnsureUser guarantees a verified Clerk subject has a local FK target before
// any organization row can reference it.
func (r *Repository) EnsureUser(ctx context.Context, userID string) error {
	return r.UpsertFromClaims(ctx, userID)
}

func upsert(ctx context.Context, db executor, user User) error {
	_, err := db.Exec(ctx, `INSERT INTO users
		(id,email,email_verified,display_name,given_name,family_name,avatar_url,deleted_at)
		VALUES($1,$2,$3,$4,$5,$6,$7,NULL)
		ON CONFLICT (id) DO UPDATE SET
			email=EXCLUDED.email,
			email_verified=EXCLUDED.email_verified,
			display_name=EXCLUDED.display_name,
			given_name=EXCLUDED.given_name,
			family_name=EXCLUDED.family_name,
			avatar_url=EXCLUDED.avatar_url,
			deleted_at=NULL,
			updated_at=now()`,
		strings.TrimSpace(user.ID), strings.ToLower(strings.TrimSpace(user.Email)),
		user.EmailVerified, user.DisplayName, user.GivenName, user.FamilyName,
		user.AvatarURL)
	return err
}
