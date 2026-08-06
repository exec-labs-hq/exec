package users

import (
	"context"
	"strings"

	"github.com/jackc/pgx/v5"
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

// ApplyWebhook commits delivery deduplication and the user mirror mutation in
// one transaction. Returning nil for an existing svix ID makes retries safe.
func (r *Repository) ApplyWebhook(ctx context.Context, svixID, eventType string, user *User, deletedID string) error {
	tx, err := r.pool.BeginTx(ctx, pgx.TxOptions{})
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	tag, err := tx.Exec(ctx, `INSERT INTO clerk_webhook_deliveries(svix_id,event_type) VALUES($1,$2) ON CONFLICT DO NOTHING`, svixID, eventType)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return tx.Commit(ctx)
	}
	if user != nil {
		if err := upsert(ctx, tx, *user); err != nil {
			return err
		}
	} else if deletedID != "" {
		if _, err := tx.Exec(ctx, `UPDATE users SET deleted_at=COALESCE(deleted_at,now()),updated_at=now() WHERE id=$1`, deletedID); err != nil {
			return err
		}
	}
	return tx.Commit(ctx)
}
