// Package appactivity records which people used the desktop app and which
// surfaces they used, for product metrics that need identity (DAU, retention,
// activation). It stores no content, only the day, an install, and surface names.
package appactivity

import (
	"context"
	"errors"
	"regexp"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	// maxFeatures bounds one batch's surfaces. The catalog has fewer; the column allows 64.
	maxFeatures       = 32
	maxOrganizationID = 64
	maxInstallsPerDay = 16
)

// Querier is satisfied by both a pgxpool.Pool and a pgx.Tx so deletion hooks
// can run inside a Clerk webhook transaction without an import cycle.
type Querier interface {
	Exec(context.Context, string, ...any) (pgconn.CommandTag, error)
}

var (
	versionPattern   = regexp.MustCompile(`^[0-9A-Za-z][0-9A-Za-z.+_-]{0,31}$`)
	featurePattern   = regexp.MustCompile(`^[a-z0-9_]{1,32}$`)
	operatingSystems = map[string]bool{"macos": true, "windows": true, "linux": true, "other": true}
)

// ErrInvalid means the activity does not match the stored shape.
var ErrInvalid = errors.New("invalid app activity")

// Activity is one install's report for the current UTC day.
type Activity struct {
	UserID         string
	OrganizationID string
	InstallID      string
	AppVersion     string
	OS             string
	Features       []string
}

// Repository persists activity in Postgres.
type Repository struct{ pool *pgxpool.Pool }

// NewRepository returns a repository over pool.
func NewRepository(pool *pgxpool.Pool) *Repository { return &Repository{pool: pool} }

// Validate checks the install-supplied fields. The user comes from the verified
// session, never from the request.
func (a Activity) Validate() error {
	if a.UserID == "" || len(a.OrganizationID) > maxOrganizationID || !versionPattern.MatchString(a.AppVersion) || !operatingSystems[a.OS] || len(a.Features) > maxFeatures {
		return ErrInvalid
	}
	if !uuidPattern.MatchString(a.InstallID) {
		return ErrInvalid
	}
	for _, feature := range a.Features {
		if !featurePattern.MatchString(feature) {
			return ErrInvalid
		}
	}
	return nil
}

var uuidPattern = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

// Record upserts today's row for the install and the first use of each surface,
// in one transaction so a surface is never listed without its first-use row.
// Replaying the same report changes nothing but last_seen_at.
func (r *Repository) Record(ctx context.Context, a Activity) error {
	if err := a.Validate(); err != nil {
		return err
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var activeUser string
	if err := tx.QueryRow(ctx, `SELECT id FROM users WHERE id = $1 AND deleted_at IS NULL FOR SHARE`, a.UserID).Scan(&activeUser); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		return err
	}
	features := a.Features
	if features == nil {
		features = []string{}
	}
	organization := any(nil)
	if a.OrganizationID != "" {
		organization = a.OrganizationID
	}
	tag, err := tx.Exec(ctx, `
		WITH today AS (SELECT (now() AT TIME ZONE 'utc')::date AS d)
		INSERT INTO app_activity (day, user_id, install_id, organization_id, app_version, os, features)
		SELECT today.d, $1, $2::uuid, $3, $4, $5, $6
		FROM today
		WHERE EXISTS (SELECT 1 FROM users WHERE id = $1 AND deleted_at IS NULL)
		  AND (
			EXISTS (SELECT 1 FROM app_activity WHERE day = today.d AND user_id = $1 AND install_id = $2::uuid)
			OR (SELECT count(*) FROM app_activity WHERE day = today.d AND user_id = $1) < $7
		  )
		ON CONFLICT (day, user_id, install_id) DO UPDATE SET
			last_seen_at = now(),
			organization_id = COALESCE(EXCLUDED.organization_id, app_activity.organization_id),
			app_version = EXCLUDED.app_version,
			features = ARRAY(SELECT DISTINCT f FROM unnest(app_activity.features || EXCLUDED.features) AS f ORDER BY f LIMIT 64)`,
		a.UserID, a.InstallID, organization, a.AppVersion, a.OS, features, maxInstallsPerDay)
	if err != nil {
		return err
	}
	if tag.RowsAffected() > 0 && len(features) > 0 {
		if _, err := tx.Exec(ctx, `
			INSERT INTO app_feature_first_use (user_id, feature, first_day)
			SELECT $1, f, (now() AT TIME ZONE 'utc')::date
			FROM unnest($2::text[]) AS f
			WHERE EXISTS (SELECT 1 FROM users WHERE id = $1 AND deleted_at IS NULL)
			ON CONFLICT (user_id, feature) DO NOTHING`, a.UserID, features); err != nil {
			return err
		}
	}
	return tx.Commit(ctx)
}

// DeleteByUser removes every activity and feature first-use row for a user.
func DeleteByUser(ctx context.Context, db Querier, userID string) error {
	trimmed := strings.TrimSpace(userID)
	if _, err := db.Exec(ctx, `DELETE FROM app_feature_first_use WHERE user_id = $1`, trimmed); err != nil {
		return err
	}
	_, err := db.Exec(ctx, `DELETE FROM app_activity WHERE user_id = $1`, trimmed)
	return err
}

// ClearOrganization detaches activity rows from a deleted organization without removing user DAU history.
func ClearOrganization(ctx context.Context, db Querier, organizationID string) error {
	_, err := db.Exec(ctx, `UPDATE app_activity SET organization_id = NULL WHERE organization_id = $1`,
		strings.TrimSpace(organizationID))
	return err
}
