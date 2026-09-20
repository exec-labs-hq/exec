package goals

import (
	"context"
	"errors"
	"os"
	"strconv"
	"sync/atomic"
	"testing"
	"time"

	"github.com/exec/api/internal/cloudrepos"
	"github.com/jackc/pgx/v5/pgxpool"
)

func testPool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	url := os.Getenv("EXEC_TEST_DATABASE_URL")
	if url == "" {
		if os.Getenv("CI") != "" {
			t.Fatal("EXEC_TEST_DATABASE_URL is required in CI: goal projection boundaries must be checked")
		}
		t.Skip("EXEC_TEST_DATABASE_URL is not set")
	}
	pool, err := pgxpool.New(context.Background(), url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	return pool
}

var testSequence atomic.Int64

func suffix() string {
	return strconv.FormatInt(time.Now().UnixNano(), 36) + strconv.FormatInt(testSequence.Add(1), 36)
}

func seedUser(t *testing.T, pool *pgxpool.Pool) string {
	t.Helper()
	id := "user_g" + suffix()
	if _, err := pool.Exec(context.Background(), `INSERT INTO users(id,email,email_verified,display_name,given_name)
		VALUES($1,$2,true,'Goal Test','Goal')`, id, id+"@acme.test"); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _, _ = pool.Exec(context.Background(), `DELETE FROM users WHERE id=$1`, id) })
	return id
}

func seedOrganization(t *testing.T, pool *pgxpool.Pool) string {
	t.Helper()
	id := "org_g" + suffix()
	if _, err := pool.Exec(context.Background(), `INSERT INTO organizations(id,name) VALUES($1,'Acme')`, id); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _, _ = pool.Exec(context.Background(), `DELETE FROM organizations WHERE id=$1`, id) })
	return id
}

func projection(id string, version int64, remote string) GoalProjection {
	return GoalProjection{
		ID: id, Project: cloudrepos.Identity{CanonicalRemote: remote, Origin: cloudrepos.OriginRemote, DisplayName: "Acme"},
		Key: "EXE-1", Slug: "reduce-flaky-tests", Title: "Reduce flaky tests", Objective: "Fix the flakiest test.",
		Origin: OriginChat, Priority: PriorityNone, Version: version,
	}
}

func TestGoalProjectionIsMonotonicAndTenantScoped(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	service := NewService(NewRepository(pool))
	owner, intruder := seedUser(t, pool), seedUser(t, pool)
	firstOrg, secondOrg := seedOrganization(t, pool), seedOrganization(t, pool)
	goalID := "goal_g" + suffix()
	remote := "https://github.com/acme/" + suffix()

	if _, err := service.PutGoal(ctx, firstOrg, owner, projection(goalID, 1, remote)); err != nil {
		t.Fatalf("first projection: %v", err)
	}
	newer := projection(goalID, 4, remote)
	newer.Priority = PriorityHigh
	if _, err := service.PutGoal(ctx, firstOrg, owner, newer); err != nil {
		t.Fatalf("newer projection: %v", err)
	}
	stale := projection(goalID, 2, remote)
	if _, err := service.PutGoal(ctx, firstOrg, owner, stale); err != nil {
		t.Fatalf("stale projection was not acknowledged: %v", err)
	}
	stored, err := service.GetGoal(ctx, firstOrg, owner, goalID)
	if err != nil || stored.Priority != PriorityHigh || stored.Version != 4 {
		t.Fatalf("stale projection moved goal backwards: %+v, %v", stored, err)
	}

	for _, actor := range []struct{ organizationID, userID string }{
		{secondOrg, intruder}, {firstOrg, intruder},
	} {
		if goal, err := service.PutGoal(ctx, actor.organizationID, actor.userID, projection(goalID, 9, remote)); !errors.Is(err, ErrIDTaken) || goal != nil {
			t.Fatalf("identifier collision = (%+v, %v), want hidden ErrIDTaken", goal, err)
		}
	}
}

func TestRunProjectionIsMonotonicAndOwnerOnly(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	service := NewService(NewRepository(pool))
	owner, teammate := seedUser(t, pool), seedUser(t, pool)
	organizationID := seedOrganization(t, pool)
	goalID, runID := "goal_g"+suffix(), "run_g"+suffix()
	remote := "https://github.com/acme/" + suffix()
	if _, err := service.PutGoal(ctx, organizationID, owner, projection(goalID, 1, remote)); err != nil {
		t.Fatal(err)
	}
	planning := RunProjection{ID: runID, GoalID: goalID, GoalVersion: 1, AttemptNo: 1, Trigger: TriggerChat, Phase: PhasePlanning, Version: 1}
	if _, err := service.PutRun(ctx, organizationID, owner, goalID, planning); err != nil {
		t.Fatalf("first run projection: %v", err)
	}
	started := time.Now().UTC().Truncate(time.Millisecond)
	running := planning
	running.Version, running.Phase, running.StartedAt = 2, PhaseRunning, &started
	if _, err := service.PutRun(ctx, organizationID, owner, goalID, running); err != nil {
		t.Fatalf("newer run projection: %v", err)
	}
	if stored, err := service.PutRun(ctx, organizationID, owner, goalID, planning); err != nil || stored.Phase != PhaseRunning || stored.Version != 2 {
		t.Fatalf("stale run changed stored state: %+v, %v", stored, err)
	}
	if _, err := service.PutRun(ctx, organizationID, teammate, goalID, running); !errors.Is(err, ErrNotFound) {
		t.Fatalf("teammate published someone else's run: %v", err)
	}
	updatedGoal := projection(goalID, 2, remote)
	if _, err := service.PutGoal(ctx, organizationID, owner, updatedGoal); err != nil {
		t.Fatalf("goal version advance: %v", err)
	}
	for name, changed := range map[string]RunProjection{
		"goal version": func() RunProjection { p := running; p.Version, p.GoalVersion = 3, 2; return p }(),
		"attempt":      func() RunProjection { p := running; p.Version, p.AttemptNo = 3, 2; return p }(),
		"trigger":      func() RunProjection { p := running; p.Version, p.Trigger = 3, TriggerManual; return p }(),
	} {
		t.Run(name, func(t *testing.T) {
			if _, err := service.PutRun(ctx, organizationID, owner, goalID, changed); !errors.Is(err, ErrImmutable) {
				t.Fatalf("immutable Run identity changed: %v", err)
			}
		})
	}
	ahead := running
	ahead.Version, ahead.GoalVersion = 3, 3
	if _, err := service.PutRun(ctx, organizationID, owner, goalID, ahead); !errors.Is(err, ErrValidation) {
		t.Fatalf("run from an unpublished goal version was accepted: %v", err)
	}
}

func TestGoalSummaryProjectsPlanReferenceAndProgress(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	service := NewService(NewRepository(pool))
	owner, teammate := seedUser(t, pool), seedUser(t, pool)
	organizationID := seedOrganization(t, pool)
	goalID, planID, runID := "goal_g"+suffix(), "plan_g"+suffix(), "run_g"+suffix()
	remote := "https://github.com/acme/" + suffix()
	input := projection(goalID, 1, remote)
	input.PlanID = &planID
	if _, err := service.PutGoal(ctx, organizationID, owner, input); err != nil {
		t.Fatal(err)
	}

	var repositoryID string
	if err := pool.QueryRow(ctx, `SELECT cloud_repository_id FROM goals WHERE id=$1`, goalID).Scan(&repositoryID); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO plans(
		id,organization_id,cloud_repository_id,owner_user_id,title,slug,status,branch
	) VALUES($1,$2,$3,$4,'Release checklist','release-checklist','planning','main')`,
		planID, organizationID, repositoryID, owner); err != nil {
		t.Fatal(err)
	}
	progress := "Review the release checklist."
	if _, err := service.PutRun(ctx, organizationID, owner, goalID, RunProjection{
		ID: runID, GoalID: goalID, GoalVersion: 1, AttemptNo: 1,
		Trigger: TriggerChat, Phase: PhaseRunning, ProgressSummary: &progress, Version: 1,
	}); err != nil {
		t.Fatal(err)
	}

	summary, err := service.GetGoal(ctx, organizationID, teammate, goalID)
	if err != nil {
		t.Fatal(err)
	}
	if summary.Plan == nil || summary.Plan.ID != planID || summary.Plan.Title != "Release checklist" {
		t.Fatalf("Plan reference = %+v, want linked title", summary.Plan)
	}
	if summary.LatestRun == nil || summary.LatestRun.ProgressSummary == nil || *summary.LatestRun.ProgressSummary != progress {
		t.Fatalf("Run progress = %+v, want %q", summary.LatestRun, progress)
	}
}
