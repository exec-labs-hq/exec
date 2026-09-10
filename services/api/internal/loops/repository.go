package loops

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/exec/api/internal/cloudrepos"
	"github.com/exec/api/internal/db"
	"github.com/exec/api/internal/keyset"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Querier is satisfied by both a pool and a transaction, so a projection write
// can resolve its Project and store itself atomically.
type Querier = db.Querier

// Repository is the explicit pgx persistence layer. It holds no policy:
// authorization and orchestration live in service.go.
type Repository struct{ pool *pgxpool.Pool }

// NewRepository builds a repository over the shared pool.
func NewRepository(pool *pgxpool.Pool) *Repository { return &Repository{pool: pool} }

// InTx runs fn inside one transaction, rolling back on any error or panic.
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

// uniqueViolation is Postgres SQLSTATE 23505.
func uniqueViolation(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23505"
}

// loopSelect joins the Project so a member with no local clone can still name the
// repository a Loop belongs to. The aliases `l` and `cr` are required by the
// predicates below.
const loopSelect = `l.id, l.organization_id, l.cloud_repository_id, l.owner_user_id,
	l.name, l.objective, l.loop_type, l.state,
	l.schedule_local_time, l.schedule_weekdays, l.schedule_timezone,
	l.max_run_seconds, l.version, l.created_at, l.updated_at,
	COALESCE(cr.display_name, ''), COALESCE(cr.canonical_remote, ''), COALESCE(cr.origin, 'remote')`

const loopFrom = ` FROM loops l JOIN cloud_repositories cr ON cr.id = l.cloud_repository_id`

// latestRunJoin attaches each Loop's newest Run without a second round trip. It
// is an outer join because a Loop that has never run is normal, not missing.
var latestRunJoin = ` LEFT JOIN LATERAL (SELECT ` + runColumns("s") + ` FROM loop_run_summaries s
		WHERE s.loop_id = l.id ORDER BY s.created_at DESC, s.id DESC LIMIT 1) latest ON true`

// loopRow holds the nullable and enum-typed columns of loopSelect while they are
// still database shapes. Keeping the scan targets in one struct is what lets the
// plain read and the read-with-latest-Run share a single column list instead of
// two lists that would eventually disagree.
type loopRow struct {
	loop      Loop
	loopType  string
	state     string
	localTime *string
	weekdays  *int
	timezone  *string
}

func (r *loopRow) targets() []any {
	return []any{&r.loop.ID, &r.loop.OrganizationID, &r.loop.CloudRepositoryID, &r.loop.OwnerUserID,
		&r.loop.Name, &r.loop.Objective, &r.loopType, &r.state,
		&r.localTime, &r.weekdays, &r.timezone,
		&r.loop.MaxRunSeconds, &r.loop.Version, &r.loop.CreatedAt, &r.loop.UpdatedAt,
		&r.loop.ProjectName, &r.loop.CanonicalRemote, &r.loop.RepositoryOrigin}
}

func (r *loopRow) value() Loop {
	loop := r.loop
	loop.Type, loop.State = Type(r.loopType), State(r.state)
	if r.localTime != nil && r.weekdays != nil && r.timezone != nil {
		loop.Schedule = &Schedule{LocalTime: *r.localTime, Weekdays: *r.weekdays, Timezone: *r.timezone}
	}
	return loop
}

// visibilityPredicate restricts a query to Loops the actor may read.
//
// A Loop on a local-only Project is visible to its owner alone. Two people's
// private folders are not the same Project just because both are private, so
// there is no team to share it with, and the objective is theirs.
func visibilityPredicate(actorArg int) string {
	return fmt.Sprintf("(cr.origin = 'remote' OR l.owner_user_id = $%d)", actorArg)
}

// GetLoopWithLatestRun returns one visible Loop and its newest Run in a single
// query.
//
// A Loop the actor may not see reports as not found rather than forbidden: the
// existence of somebody's private Loop is itself the private part.
func (r *Repository) GetLoopWithLatestRun(ctx context.Context, organizationID, actorUserID, loopID string) (Loop, error) {
	loop, latest, err := scanLoopWithLatestRun(r.pool.QueryRow(ctx,
		`SELECT `+loopSelect+`, `+runColumns("latest")+loopFrom+latestRunJoin+
			` WHERE l.id = $1 AND l.organization_id = $2 AND l.deleted_at IS NULL AND `+
			visibilityPredicate(3), loopID, organizationID, actorUserID))
	if errors.Is(err, pgx.ErrNoRows) {
		return Loop{}, ErrNotFound
	}
	if err != nil {
		return Loop{}, err
	}
	loop.LatestRun = latest
	return loop, nil
}

// repositoryIdentity reads the portable identity of a bound Project. Used to
// prove a Loop is not being moved between Projects, so it must not create rows.
func (r *Repository) repositoryIdentity(ctx context.Context, q Querier, repositoryID string) (cloudrepos.Identity, error) {
	var identity cloudrepos.Identity
	err := q.QueryRow(ctx,
		`SELECT canonical_remote, origin, display_name FROM cloud_repositories WHERE id = $1`, repositoryID).
		Scan(&identity.CanonicalRemote, &identity.Origin, &identity.DisplayName)
	if errors.Is(err, pgx.ErrNoRows) {
		return cloudrepos.Identity{}, ErrNotFound
	}
	return identity, err
}

// ownership is the minimum a projection write needs to decide whether the sender
// owns this identifier, without reading or returning anybody else's content.
type ownership struct {
	OrganizationID    string
	OwnerUserID       string
	CloudRepositoryID string
	Type              Type
	Version           int64
}

// lockLoop reads a Loop's ownership by id alone and locks the row for the rest of
// the transaction.
//
// The lookup is deliberately not scoped to the caller's organization. An id that
// belongs to another organization must be recognized as taken, and a query that
// filtered it out would instead report "new" and try to insert it.
func (r *Repository) lockLoop(ctx context.Context, q Querier, loopID string) (ownership, error) {
	var o ownership
	var loopType string
	err := q.QueryRow(ctx,
		`SELECT organization_id, owner_user_id, cloud_repository_id, loop_type, version
		 FROM loops WHERE id = $1 FOR UPDATE`, loopID).
		Scan(&o.OrganizationID, &o.OwnerUserID, &o.CloudRepositoryID, &loopType, &o.Version)
	if errors.Is(err, pgx.ErrNoRows) {
		return ownership{}, ErrNotFound
	}
	o.Type = Type(loopType)
	return o, err
}

func (r *Repository) insertLoop(ctx context.Context, q Querier, organizationID, ownerUserID, repositoryID string, p LoopProjection) error {
	var localTime, zone *string
	var weekdays *int
	if p.Schedule != nil {
		localTime, weekdays, zone = &p.Schedule.LocalTime, &p.Schedule.Weekdays, &p.Schedule.Timezone
	}
	_, err := q.Exec(ctx,
		`INSERT INTO loops (id, organization_id, cloud_repository_id, owner_user_id,
			name, objective, loop_type, state,
			schedule_local_time, schedule_weekdays, schedule_timezone,
			max_run_seconds, version, deleted_at)
		 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
		p.ID, organizationID, repositoryID, ownerUserID,
		p.Name, p.Objective, string(p.Type), string(p.State),
		localTime, weekdays, zone,
		p.MaxRunSeconds, p.Version, deletedAt(p.Deleted))
	if uniqueViolation(err) {
		return ErrIDTaken
	}
	return err
}

func (r *Repository) updateLoop(ctx context.Context, q Querier, p LoopProjection) error {
	var localTime, zone *string
	var weekdays *int
	if p.Schedule != nil {
		localTime, weekdays, zone = &p.Schedule.LocalTime, &p.Schedule.Weekdays, &p.Schedule.Timezone
	}
	_, err := q.Exec(ctx,
		`UPDATE loops SET name=$2, objective=$3, state=$4,
			schedule_local_time=$5, schedule_weekdays=$6, schedule_timezone=$7,
			max_run_seconds=$8, version=$9, deleted_at=$10, updated_at=now()
		 WHERE id=$1`,
		p.ID, p.Name, p.Objective, string(p.State),
		localTime, weekdays, zone,
		p.MaxRunSeconds, p.Version, deletedAt(p.Deleted))
	return err
}

func deletedAt(deleted bool) *time.Time {
	if !deleted {
		return nil
	}
	now := time.Now().UTC()
	return &now
}

// ListFilter narrows the Loops index.
type ListFilter struct {
	CloudRepositoryID string
	Cursor            string
	Limit             int
}

// Page sizes. The default is what one screen can use; the maximum bounds the
// work one request can ask this service to do.
const (
	DefaultPageSize = 50
	MaxPageSize     = 100
)

// ListLoops returns an organization's visible Loops, newest change first, with
// each Loop's latest Run attached so the index needs one query rather than one
// per row.
func (r *Repository) ListLoops(ctx context.Context, organizationID, actorUserID string, f ListFilter) ([]Loop, string, error) {
	limit := keyset.Limit(f.Limit, DefaultPageSize, MaxPageSize)
	args := []any{organizationID, actorUserID}
	where := []string{"l.organization_id = $1", "l.deleted_at IS NULL", visibilityPredicate(2)}
	if f.CloudRepositoryID != "" {
		args = append(args, f.CloudRepositoryID)
		where = append(where, fmt.Sprintf("l.cloud_repository_id = $%d", len(args)))
	}
	cursor, err := keyset.Decode(f.Cursor)
	if err != nil {
		return nil, "", ErrValidation
	}
	if cursor != nil {
		args = append(args, cursor.At, cursor.ID)
		where = append(where, fmt.Sprintf("(l.updated_at, l.id) < ($%d, $%d)", len(args)-1, len(args)))
	}
	args = append(args, limit+1)
	query := `SELECT ` + loopSelect + `, ` + runColumns("latest") + loopFrom + latestRunJoin +
		` WHERE ` + strings.Join(where, " AND ") +
		` ORDER BY l.updated_at DESC, l.id DESC LIMIT $` + strconv.Itoa(len(args))
	rows, err := r.pool.Query(ctx, query, args...)
	if err != nil {
		return nil, "", err
	}
	defer rows.Close()
	out := make([]Loop, 0, limit)
	for rows.Next() {
		loop, latest, err := scanLoopWithLatestRun(rows)
		if err != nil {
			return nil, "", err
		}
		loop.LatestRun = latest
		out = append(out, loop)
	}

	if err := rows.Err(); err != nil {
		return nil, "", err
	}
	next := ""
	if len(out) > limit {
		last := out[limit-1]
		next = keyset.Cursor{At: last.UpdatedAt, ID: last.ID}.Encode()
		out = out[:limit]
	}
	return out, next, nil
}

// runColumns renders the summary projection for a given table alias. One
// definition keeps the lateral join and the standalone list in the same order,
// which is the only thing scanRun depends on.
func runColumns(alias string) string {
	columns := []string{"id", "organization_id", "loop_id", "definition_version",
		"trigger_kind", "status", "reason_code", "scheduled_for", "started_at",
		"finished_at", "version", "projected_at", "created_at"}
	qualified := make([]string, len(columns))
	for i, column := range columns {
		qualified[i] = alias + "." + column
	}
	return strings.Join(qualified, ", ")
}

// runRow scans the summary projection. Every column is a pointer because the
// same list is used through an outer lateral join, where a Loop that has never
// run produces a full row of nulls rather than no row at all.
type runRow struct {
	id, organizationID, loopID  *string
	triggerKind, status, reason *string
	definitionVersion, version  *int64
	scheduledFor, startedAt     *time.Time
	finishedAt, projectedAt     *time.Time
	createdAt                   *time.Time
}

func (r *runRow) targets() []any {
	return []any{&r.id, &r.organizationID, &r.loopID, &r.definitionVersion,
		&r.triggerKind, &r.status, &r.reason, &r.scheduledFor, &r.startedAt,
		&r.finishedAt, &r.version, &r.projectedAt, &r.createdAt}
}

// value returns the summary, or nil when the join found no Run.
func (r *runRow) value() *RunSummary {
	if r.id == nil {
		return nil
	}
	return &RunSummary{
		ID: *r.id, OrganizationID: *r.organizationID, LoopID: *r.loopID,
		DefinitionVersion: *r.definitionVersion, TriggerKind: TriggerKind(*r.triggerKind),
		Status: RunStatus(*r.status), ReasonCode: r.reason,
		ScheduledFor: r.scheduledFor, StartedAt: r.startedAt, FinishedAt: r.finishedAt,
		Version: *r.version, ProjectedAt: *r.projectedAt, CreatedAt: *r.createdAt,
	}
}

func scanLoopWithLatestRun(row pgx.Row) (Loop, *RunSummary, error) {
	var loop loopRow
	var run runRow
	if err := row.Scan(append(loop.targets(), run.targets()...)...); err != nil {
		return Loop{}, nil, err
	}
	return loop.value(), run.value(), nil
}

// ListRuns returns one Loop's Runs, newest first, with keyset pagination.
func (r *Repository) ListRuns(ctx context.Context, loopID string, cursorToken string, requestedLimit int) ([]RunSummary, string, error) {
	limit := keyset.Limit(requestedLimit, DefaultPageSize, MaxPageSize)
	cursor, err := keyset.Decode(cursorToken)
	if err != nil {
		return nil, "", ErrValidation
	}
	args := []any{loopID}
	where := []string{"s.loop_id = $1"}
	if cursor != nil {
		args = append(args, cursor.At, cursor.ID)
		where = append(where, fmt.Sprintf("(s.created_at, s.id) < ($%d, $%d)", len(args)-1, len(args)))
	}
	args = append(args, limit+1)
	rows, err := r.pool.Query(ctx,
		`SELECT `+runColumns("s")+` FROM loop_run_summaries s WHERE `+strings.Join(where, " AND ")+
			` ORDER BY s.created_at DESC, s.id DESC LIMIT $`+strconv.Itoa(len(args)), args...)
	if err != nil {
		return nil, "", err
	}
	defer rows.Close()
	out := make([]RunSummary, 0, limit)
	for rows.Next() {
		var raw runRow
		if err := rows.Scan(raw.targets()...); err != nil {
			return nil, "", err
		}
		if run := raw.value(); run != nil {
			out = append(out, *run)
		}
	}
	if err := rows.Err(); err != nil {
		return nil, "", err
	}
	next := ""
	if len(out) > limit {
		last := out[limit-1]
		next = keyset.Cursor{At: last.CreatedAt, ID: last.ID}.Encode()
		out = out[:limit]
	}
	return out, next, nil
}

// lockRun reads a Run's ownership by id alone and locks it, for the same reason
// lockLoop does.
func (r *Repository) lockRun(ctx context.Context, q Querier, runID string) (string, int64, error) {
	var loopID string
	var version int64
	err := q.QueryRow(ctx, `SELECT loop_id, version FROM loop_run_summaries WHERE id = $1 FOR UPDATE`, runID).
		Scan(&loopID, &version)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", 0, ErrNotFound
	}
	return loopID, version, err
}

func (r *Repository) insertRun(ctx context.Context, q Querier, organizationID string, p RunProjection) error {
	_, err := q.Exec(ctx,
		`INSERT INTO loop_run_summaries (id, organization_id, loop_id, definition_version,
			trigger_kind, status, reason_code, scheduled_for, started_at, finished_at, version, projected_at)
		 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11, now())`,
		p.ID, organizationID, p.LoopID, p.DefinitionVersion, string(p.TriggerKind), string(p.Status),
		nullIfEmpty(p.ReasonCode), p.ScheduledFor, p.StartedAt, p.FinishedAt, p.Version)
	if uniqueViolation(err) {
		return ErrIDTaken
	}
	return err
}

func (r *Repository) updateRun(ctx context.Context, q Querier, p RunProjection) error {
	_, err := q.Exec(ctx,
		`UPDATE loop_run_summaries SET definition_version=$2, status=$3, reason_code=$4,
			started_at=$5, finished_at=$6, version=$7, projected_at=now(), updated_at=now()
		 WHERE id=$1`,
		p.ID, p.DefinitionVersion, string(p.Status), nullIfEmpty(p.ReasonCode),
		p.StartedAt, p.FinishedAt, p.Version)
	return err
}

// GetRun returns one Run summary by id, scoped to its Loop.
func (r *Repository) GetRun(ctx context.Context, loopID, runID string) (RunSummary, error) {
	var raw runRow
	err := r.pool.QueryRow(ctx,
		`SELECT `+runColumns("s")+` FROM loop_run_summaries s WHERE s.id = $1 AND s.loop_id = $2`,
		runID, loopID).Scan(raw.targets()...)
	if errors.Is(err, pgx.ErrNoRows) {
		return RunSummary{}, ErrNotFound
	}
	if err != nil {
		return RunSummary{}, err
	}
	return *raw.value(), nil
}

func nullIfEmpty(v string) *string {
	if v == "" {
		return nil
	}
	return &v
}
