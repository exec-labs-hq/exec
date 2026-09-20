package goals

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/exec/api/internal/keyset"
	"github.com/jackc/pgx/v5"
)

const goalSelect = `g.id, g.organization_id, g.cloud_repository_id, g.owner_user_id,
	g.goal_key, g.slug, g.title, g.objective, g.origin, g.plan_id, g.priority,
	g.schedule_local_time, g.schedule_weekdays, g.schedule_timezone, g.schedule_state, g.schedule_max_run_seconds,
	g.version, g.created_at, g.updated_at,
	COALESCE(cr.display_name, ''), COALESCE(cr.canonical_remote, ''), COALESCE(cr.origin, 'remote'),
	p.id, p.title`

const goalFrom = ` FROM goals g JOIN cloud_repositories cr
	ON cr.id = g.cloud_repository_id AND cr.organization_id = g.organization_id
	LEFT JOIN plans p ON p.id = g.plan_id AND p.organization_id = g.organization_id AND p.deleted_at IS NULL`

var latestRunJoin = ` LEFT JOIN LATERAL (SELECT ` + runColumns("r") + ` FROM goal_runs r
	WHERE r.goal_id = g.id ORDER BY r.attempt_no DESC, r.id DESC LIMIT 1) latest ON true`

type goalRow struct {
	goal                               Goal
	origin, priority                   string
	planID                             *string
	planReferenceID, planTitle         *string
	localTime, timezone, scheduleState *string
	weekdays, maxRunSeconds            *int
}

func (r *goalRow) targets() []any {
	return []any{&r.goal.ID, &r.goal.OrganizationID, &r.goal.CloudRepositoryID, &r.goal.OwnerUserID,
		&r.goal.Key, &r.goal.Slug, &r.goal.Title, &r.goal.Objective, &r.origin, &r.planID, &r.priority,
		&r.localTime, &r.weekdays, &r.timezone, &r.scheduleState, &r.maxRunSeconds,
		&r.goal.Version, &r.goal.CreatedAt, &r.goal.UpdatedAt,
		&r.goal.RepositoryName, &r.goal.CanonicalRemote, &r.goal.RepositoryOrigin,
		&r.planReferenceID, &r.planTitle}
}

func (r *goalRow) value() Goal {
	goal := r.goal
	goal.Origin, goal.Priority, goal.PlanID = Origin(r.origin), Priority(r.priority), r.planID
	if r.planReferenceID != nil && r.planTitle != nil {
		goal.Plan = &PlanReference{ID: *r.planReferenceID, Title: *r.planTitle}
	}
	if r.localTime != nil && r.weekdays != nil && r.timezone != nil && r.scheduleState != nil && r.maxRunSeconds != nil {
		state := ScheduleState(*r.scheduleState)
		goal.Schedule = &Schedule{LocalTime: *r.localTime, Weekdays: *r.weekdays, Timezone: *r.timezone}
		goal.ScheduleState, goal.MaxRunSeconds = &state, r.maxRunSeconds
	}
	return goal
}

func runColumns(alias string) string {
	columns := []string{"id", "organization_id", "goal_id", "goal_version", "attempt_no", "trigger", "phase", "progress_summary", "outcome",
		"scheduled_for", "started_at", "ended_at", "version", "projected_at", "created_at"}
	for index, column := range columns {
		columns[index] = alias + "." + column
	}
	return strings.Join(columns, ", ")
}

type runRow struct {
	id, organizationID, goalID                               *string
	goalVersion, attemptNo, version                          *int64
	trigger, phase, progressSummary                          *string
	outcome                                                  *string
	scheduledFor, startedAt, endedAt, projectedAt, createdAt *time.Time
}

func (r *runRow) targets() []any {
	return []any{&r.id, &r.organizationID, &r.goalID, &r.goalVersion, &r.attemptNo, &r.trigger, &r.phase, &r.progressSummary, &r.outcome,
		&r.scheduledFor, &r.startedAt, &r.endedAt, &r.version, &r.projectedAt, &r.createdAt}
}

func (r *runRow) value() *RunSummary {
	if r.id == nil {
		return nil
	}
	var outcome *Outcome
	if r.outcome != nil {
		value := Outcome(*r.outcome)
		outcome = &value
	}
	value := redactRun(RunProjection{ID: *r.id, GoalID: *r.goalID, GoalVersion: *r.goalVersion,
		AttemptNo: *r.attemptNo, Trigger: Trigger(*r.trigger), Phase: Phase(*r.phase), ProgressSummary: r.progressSummary, Outcome: outcome,
		ScheduledFor: r.scheduledFor, StartedAt: r.startedAt, EndedAt: r.endedAt, Version: *r.version},
		*r.organizationID, *r.projectedAt, *r.createdAt)
	return &value
}

func scanGoalWithLatestRun(row pgx.Row) (Goal, *RunSummary, error) {
	var goal goalRow
	var run runRow
	if err := row.Scan(append(goal.targets(), run.targets()...)...); err != nil {
		return Goal{}, nil, err
	}
	return goal.value(), run.value(), nil
}

func (r *Repository) GetGoalWithLatestRun(ctx context.Context, organizationID, actorUserID, goalID string) (Goal, error) {
	goal, latest, err := scanGoalWithLatestRun(r.pool.QueryRow(ctx,
		`SELECT `+goalSelect+`, `+runColumns("latest")+goalFrom+latestRunJoin+
			` WHERE g.id = $1 AND g.organization_id = $2 AND g.deleted_at IS NULL AND `+visibilityPredicate(3),
		goalID, organizationID, actorUserID))
	if errors.Is(err, pgx.ErrNoRows) {
		return Goal{}, ErrNotFound
	}
	if err != nil {
		return Goal{}, err
	}
	goal.LatestRun = latest
	return goal, nil
}

func (r *Repository) ListGoals(ctx context.Context, organizationID, actorUserID string, filter ListFilter) ([]Goal, string, error) {
	limit := keyset.Limit(filter.Limit, DefaultPageSize, MaxPageSize)
	args := []any{organizationID, actorUserID}
	where := []string{"g.organization_id = $1", "g.deleted_at IS NULL", visibilityPredicate(2)}
	if filter.CloudRepositoryID != "" {
		args = append(args, filter.CloudRepositoryID)
		where = append(where, fmt.Sprintf("g.cloud_repository_id = $%d", len(args)))
	}
	cursor, err := keyset.Decode(filter.Cursor)
	if err != nil {
		return nil, "", ErrValidation
	}
	if cursor != nil {
		args = append(args, cursor.At, cursor.ID)
		where = append(where, fmt.Sprintf("(g.updated_at, g.id) < ($%d, $%d)", len(args)-1, len(args)))
	}
	args = append(args, limit+1)
	query := `SELECT ` + goalSelect + `, ` + runColumns("latest") + goalFrom + latestRunJoin +
		` WHERE ` + strings.Join(where, " AND ") + ` ORDER BY g.updated_at DESC, g.id DESC LIMIT $` + strconv.Itoa(len(args))
	rows, err := r.pool.Query(ctx, query, args...)
	if err != nil {
		return nil, "", err
	}
	defer rows.Close()
	items := make([]Goal, 0, limit)
	for rows.Next() {
		goal, latest, err := scanGoalWithLatestRun(rows)
		if err != nil {
			return nil, "", err
		}
		goal.LatestRun = latest
		items = append(items, goal)
	}
	if err := rows.Err(); err != nil {
		return nil, "", err
	}
	next := ""
	if len(items) > limit {
		last := items[limit-1]
		next = keyset.Cursor{At: last.UpdatedAt, ID: last.ID}.Encode()
		items = items[:limit]
	}
	return items, next, nil
}

func (r *Repository) ListRuns(ctx context.Context, goalID, cursorToken string, requestedLimit int) ([]RunSummary, string, error) {
	limit := keyset.Limit(requestedLimit, DefaultPageSize, MaxPageSize)
	cursor, err := keyset.Decode(cursorToken)
	if err != nil {
		return nil, "", ErrValidation
	}
	args := []any{goalID}
	where := []string{"r.goal_id = $1"}
	if cursor != nil {
		args = append(args, cursor.At, cursor.ID)
		where = append(where, fmt.Sprintf("(r.created_at, r.id) < ($%d, $%d)", len(args)-1, len(args)))
	}
	args = append(args, limit+1)
	rows, err := r.pool.Query(ctx, `SELECT `+runColumns("r")+` FROM goal_runs r WHERE `+strings.Join(where, " AND ")+
		` ORDER BY r.created_at DESC, r.id DESC LIMIT $`+strconv.Itoa(len(args)), args...)
	if err != nil {
		return nil, "", err
	}
	defer rows.Close()
	items := make([]RunSummary, 0, limit)
	for rows.Next() {
		var raw runRow
		if err := rows.Scan(raw.targets()...); err != nil {
			return nil, "", err
		}
		if run := raw.value(); run != nil {
			items = append(items, *run)
		}
	}
	if err := rows.Err(); err != nil {
		return nil, "", err
	}
	next := ""
	if len(items) > limit {
		last := items[limit-1]
		next = keyset.Cursor{At: last.CreatedAt, ID: last.ID}.Encode()
		items = items[:limit]
	}
	return items, next, nil
}

func (r *Repository) GetRun(ctx context.Context, goalID, runID string) (RunSummary, error) {
	var raw runRow
	err := r.pool.QueryRow(ctx, `SELECT `+runColumns("r")+` FROM goal_runs r WHERE r.id = $1 AND r.goal_id = $2`, runID, goalID).
		Scan(raw.targets()...)
	if errors.Is(err, pgx.ErrNoRows) {
		return RunSummary{}, ErrNotFound
	}
	if err != nil {
		return RunSummary{}, err
	}
	return *raw.value(), nil
}
