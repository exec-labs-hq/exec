package migrations_test

import (
	"context"
	"database/sql"
	"os"
	"testing"

	"github.com/exec/api/migrations"
	_ "github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"
)

func migrationDB(t *testing.T) *sql.DB {
	t.Helper()
	url := os.Getenv("EXEC_TEST_MIGRATION_DATABASE_URL")
	if url == "" {
		if os.Getenv("CI") != "" {
			t.Fatal("EXEC_TEST_MIGRATION_DATABASE_URL is required in CI")
		}
		t.Skip("EXEC_TEST_MIGRATION_DATABASE_URL is not set")
	}
	db, err := sql.Open("pgx", url)
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Ping(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	goose.SetBaseFS(migrations.Files)
	if err := goose.SetDialect("postgres"); err != nil {
		t.Fatal(err)
	}
	return db
}

func migrate(t *testing.T, db *sql.DB, command string) {
	t.Helper()
	if err := goose.RunContext(context.Background(), command, db, "."); err != nil {
		t.Fatalf("goose %s: %v", command, err)
	}
}

func exec(t *testing.T, db *sql.DB, query string, args ...any) {
	t.Helper()
	if _, err := db.Exec(query, args...); err != nil {
		t.Fatalf("%s: %v", query, err)
	}
}

func functionExists(t *testing.T, db *sql.DB, signature string) bool {
	t.Helper()
	var exists bool
	if err := db.QueryRow(`SELECT to_regprocedure($1) IS NOT NULL`, signature).Scan(&exists); err != nil {
		t.Fatal(err)
	}
	return exists
}

func triggerExists(t *testing.T, db *sql.DB, table, trigger string) bool {
	t.Helper()
	var exists bool
	if err := db.QueryRow(`SELECT EXISTS (
		SELECT 1 FROM pg_trigger
		WHERE tgrelid = $1::regclass AND tgname = $2 AND NOT tgisinternal
	)`, table, trigger).Scan(&exists); err != nil {
		t.Fatal(err)
	}
	return exists
}

func TestPlanRetirementPreservesGoalAndRunHistoryAcrossRollback(t *testing.T) {
	db := migrationDB(t)
	migrate(t, db, "up")
	migrate(t, db, "down")

	t.Cleanup(func() {
		migrate(t, db, "up")
		exec(t, db, `DELETE FROM retired_plans.goal_plan_links WHERE goal_id='goal_retirement_rt'`)
		exec(t, db, `DELETE FROM organizations WHERE id='org_retirement_rt'`)
		exec(t, db, `DELETE FROM users WHERE id='user_retirement_rt'`)
	})

	exec(t, db, `INSERT INTO users(id,email,email_verified,display_name,given_name)
		VALUES('user_retirement_rt','retirement@example.test',true,'Retirement','Plan')`)
	exec(t, db, `INSERT INTO organizations(id,name,slug,created_by_user_id)
		VALUES('org_retirement_rt','Retirement','retirement','user_retirement_rt')`)
	exec(t, db, `INSERT INTO cloud_repositories(id,organization_id,canonical_remote,origin,display_name)
		VALUES('repo_retirement_rt','org_retirement_rt','github.com/acme/retirement','remote','retirement')`)
	exec(t, db, `INSERT INTO plans(id,organization_id,cloud_repository_id,owner_user_id,title,slug,status,branch)
		VALUES('plan_retirement_rt','org_retirement_rt','repo_retirement_rt','user_retirement_rt','Retirement','retirement','planning','main')`)
	exec(t, db, `INSERT INTO goals(
		id,organization_id,cloud_repository_id,owner_user_id,goal_key,slug,title,objective,origin,plan_id,priority,version
	) VALUES(
		'goal_retirement_rt','org_retirement_rt','repo_retirement_rt','user_retirement_rt',
		'EXE-1','retire-plans','Retire Plans','Keep Goal history','plan','plan_retirement_rt','none',1
	)`)
	exec(t, db, `INSERT INTO goal_runs(
		id,organization_id,goal_id,goal_version,attempt_no,trigger,phase,version
	) VALUES(
		'run_retirement_rt','org_retirement_rt','goal_retirement_rt',1,1,'plan','planning',1
	)`)

	migrate(t, db, "up")

	var origin, trigger, archivedPlanID string
	if err := db.QueryRow(`SELECT origin FROM goals WHERE id='goal_retirement_rt'`).Scan(&origin); err != nil {
		t.Fatal(err)
	}
	if origin != "plan" {
		t.Fatalf("Kanban goal origin = %q, want plan", origin)
	}
	if err := db.QueryRow(`SELECT trigger FROM goal_runs WHERE id='run_retirement_rt'`).Scan(&trigger); err != nil {
		t.Fatal(err)
	}
	if trigger != "plan" {
		t.Fatalf("Kanban run trigger = %q, want plan", trigger)
	}
	if err := db.QueryRow(`SELECT plan_id FROM retired_plans.goal_plan_links WHERE goal_id='goal_retirement_rt'`).Scan(&archivedPlanID); err != nil {
		t.Fatal(err)
	}
	if archivedPlanID != "plan_retirement_rt" {
		t.Fatalf("archived Plan reference = %q", archivedPlanID)
	}

	var planColumn, publicPlans, archivedPlans bool
	if err := db.QueryRow(`SELECT EXISTS (
		SELECT 1 FROM information_schema.columns
		WHERE table_schema='public' AND table_name='goals' AND column_name='plan_id'
	)`).Scan(&planColumn); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRow(`SELECT to_regclass('public.plans') IS NOT NULL`).Scan(&publicPlans); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRow(`SELECT to_regclass('retired_plans.plans') IS NOT NULL`).Scan(&archivedPlans); err != nil {
		t.Fatal(err)
	}
	if planColumn || publicPlans || !archivedPlans {
		t.Fatalf("active Plan storage was not retired: plan_id=%t public_plans=%t archived_plans=%t", planColumn, publicPlans, archivedPlans)
	}
	for _, signature := range []string{
		"public.enforce_plan_comment_thread_depth()",
		"public.enforce_plan_review_batch_budget()",
		"public.enforce_plan_review_comment_limit()",
		"public.recompute_plan_human_approval()",
	} {
		if functionExists(t, db, signature) {
			t.Fatalf("retired Plan function remained active: %s", signature)
		}
	}

	migrate(t, db, "down")

	var restoredPlanID, restoredOrigin, restoredTrigger string
	if err := db.QueryRow(`SELECT plan_id, origin FROM goals WHERE id='goal_retirement_rt'`).Scan(&restoredPlanID, &restoredOrigin); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRow(`SELECT trigger FROM goal_runs WHERE id='run_retirement_rt'`).Scan(&restoredTrigger); err != nil {
		t.Fatal(err)
	}
	if restoredPlanID != "plan_retirement_rt" || restoredOrigin != "plan" || restoredTrigger != "plan" {
		t.Fatalf("rollback lost Plan history: plan_id=%q origin=%q trigger=%q", restoredPlanID, restoredOrigin, restoredTrigger)
	}
	for _, check := range []struct {
		table, trigger, signature string
	}{
		{"public.plan_comments", "plan_comments_thread_depth", "public.enforce_plan_comment_thread_depth()"},
		{"public.plan_review_runs", "plan_review_runs_batch_budget", "public.enforce_plan_review_batch_budget()"},
		{"public.plan_comments", "plan_comments_review_limit", "public.enforce_plan_review_comment_limit()"},
	} {
		if !functionExists(t, db, check.signature) || !triggerExists(t, db, check.table, check.trigger) {
			t.Fatalf("rollback did not restore %s on %s", check.trigger, check.table)
		}
	}
}
