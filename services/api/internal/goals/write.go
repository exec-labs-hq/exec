package goals

import (
	"context"
	"time"
)

func scheduleValues(p GoalProjection) (localTime *string, weekdays *int, timezone *string, state *string, maxRunSeconds *int) {
	if p.Schedule == nil {
		return nil, nil, nil, nil, nil
	}
	stateValue := string(*p.ScheduleState)
	return &p.Schedule.LocalTime, &p.Schedule.Weekdays, &p.Schedule.Timezone, &stateValue, p.MaxRunSeconds
}

func deletedAt(deleted bool) *time.Time {
	if !deleted {
		return nil
	}
	now := time.Now().UTC()
	return &now
}

func (r *Repository) insertGoal(ctx context.Context, q Querier, organizationID, ownerUserID, repositoryID string, p GoalProjection) error {
	localTime, weekdays, timezone, state, maxRunSeconds := scheduleValues(p)
	_, err := q.Exec(ctx, `INSERT INTO goals (
		id, organization_id, cloud_repository_id, owner_user_id, goal_key, slug, title, objective,
		origin, plan_id, priority, schedule_local_time, schedule_weekdays, schedule_timezone,
		schedule_state, schedule_max_run_seconds, version, deleted_at)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
		p.ID, organizationID, repositoryID, ownerUserID, p.Key, p.Slug, p.Title, p.Objective,
		string(p.Origin), nullIfEmpty(p.PlanID), string(p.Priority), localTime, weekdays, timezone,
		state, maxRunSeconds, p.Version, deletedAt(p.Deleted))
	if uniqueViolation(err) {
		return ErrIDTaken
	}
	return err
}

func (r *Repository) updateGoal(ctx context.Context, q Querier, p GoalProjection) error {
	localTime, weekdays, timezone, state, maxRunSeconds := scheduleValues(p)
	_, err := q.Exec(ctx, `UPDATE goals SET title=$2, objective=$3, plan_id=$4, priority=$5,
		schedule_local_time=$6, schedule_weekdays=$7, schedule_timezone=$8, schedule_state=$9,
		schedule_max_run_seconds=$10, version=$11, deleted_at=$12, updated_at=now()
		WHERE id=$1`, p.ID, p.Title, p.Objective, nullIfEmpty(p.PlanID), string(p.Priority),
		localTime, weekdays, timezone, state, maxRunSeconds, p.Version, deletedAt(p.Deleted))
	return err
}

func (r *Repository) insertRun(ctx context.Context, q Querier, organizationID string, p RunProjection) error {
	_, err := q.Exec(ctx, `INSERT INTO goal_runs (
		id, organization_id, goal_id, goal_version, attempt_no, trigger, phase, outcome,
		progress_summary, scheduled_for, started_at, ended_at, version, projected_at)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,now())`,
		p.ID, organizationID, p.GoalID, p.GoalVersion, p.AttemptNo, string(p.Trigger), string(p.Phase),
		nullOutcome(p.Outcome), p.ProgressSummary, p.ScheduledFor, p.StartedAt, p.EndedAt, p.Version)
	if uniqueViolation(err) {
		return ErrIDTaken
	}
	return err
}

func (r *Repository) updateRun(ctx context.Context, q Querier, p RunProjection) error {
	_, err := q.Exec(ctx, `UPDATE goal_runs SET phase=$2, outcome=$3, progress_summary=$4, started_at=$5, ended_at=$6,
		version=$7, projected_at=now(), updated_at=now() WHERE id=$1`,
		p.ID, string(p.Phase), nullOutcome(p.Outcome), p.ProgressSummary, p.StartedAt, p.EndedAt, p.Version)
	return err
}

func (r *Repository) touchGoal(ctx context.Context, q Querier, goalID string) error {
	_, err := q.Exec(ctx, `UPDATE goals SET updated_at=now() WHERE id=$1`, goalID)
	return err
}

func nullIfEmpty(value *string) *string {
	if value == nil || *value == "" {
		return nil
	}
	return value
}

func nullOutcome(value *Outcome) *string {
	if value == nil {
		return nil
	}
	text := string(*value)
	return &text
}
