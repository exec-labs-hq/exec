package goals

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/exec/api/internal/cloudrepos"
	"github.com/exec/api/internal/db"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Querier is shared by the pool and a transaction so a projection can resolve
// its repository and update one aggregate atomically.
type Querier = db.Querier

type Repository struct{ pool *pgxpool.Pool }

func NewRepository(pool *pgxpool.Pool) *Repository { return &Repository{pool: pool} }

func (r *Repository) InTx(ctx context.Context, fn func(Querier) error) error {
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

func uniqueViolation(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23505"
}

func visibilityPredicate(actorArg int) string {
	return fmt.Sprintf("(cr.origin = 'remote' OR g.owner_user_id = $%d)", actorArg)
}

type goalOwnership struct {
	OrganizationID    string
	OwnerUserID       string
	CloudRepositoryID string
	Key               string
	Slug              string
	Origin            Origin
	Version           int64
}

func (r *Repository) lockGoal(ctx context.Context, q Querier, goalID string) (goalOwnership, error) {
	var ownership goalOwnership
	var origin string
	err := q.QueryRow(ctx, `SELECT organization_id, owner_user_id, cloud_repository_id, goal_key, slug, origin, version
		FROM goals WHERE id = $1 FOR UPDATE`, goalID).
		Scan(&ownership.OrganizationID, &ownership.OwnerUserID, &ownership.CloudRepositoryID,
			&ownership.Key, &ownership.Slug, &origin, &ownership.Version)
	if errors.Is(err, pgx.ErrNoRows) {
		return goalOwnership{}, ErrNotFound
	}
	ownership.Origin = Origin(origin)
	return ownership, err
}

type runOwnership struct {
	GoalID, Trigger                 string
	GoalVersion, AttemptNo, Version int64
	ScheduledFor                    *time.Time
}

func (r *Repository) lockRun(ctx context.Context, q Querier, runID string) (runOwnership, error) {
	var ownership runOwnership
	err := q.QueryRow(ctx, `SELECT goal_id, goal_version, attempt_no, trigger, scheduled_for, version
		FROM goal_runs WHERE id = $1 FOR UPDATE`, runID).
		Scan(&ownership.GoalID, &ownership.GoalVersion, &ownership.AttemptNo, &ownership.Trigger,
			&ownership.ScheduledFor, &ownership.Version)
	if errors.Is(err, pgx.ErrNoRows) {
		return runOwnership{}, ErrNotFound
	}
	return ownership, err
}

func (r *Repository) repositoryIdentity(ctx context.Context, q Querier, repositoryID string) (cloudrepos.Identity, error) {
	var identity cloudrepos.Identity
	err := q.QueryRow(ctx, `SELECT canonical_remote, origin, display_name FROM cloud_repositories WHERE id = $1`, repositoryID).
		Scan(&identity.CanonicalRemote, &identity.Origin, &identity.DisplayName)
	if errors.Is(err, pgx.ErrNoRows) {
		return cloudrepos.Identity{}, ErrNotFound
	}
	return identity, err
}
