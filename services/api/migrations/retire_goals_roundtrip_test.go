package migrations_test

import (
	"database/sql"
	"testing"
)

// 000026 drops the uploaded Goal copies. Its rollback must restore an empty,
// writable schema in the shape 000025 left, including the archived Plan links.
func TestGoalUploadRetirementRoundTrip(t *testing.T) {
	db := migrationDB(t)
	migrateUpTo(t, db, 25)
	t.Cleanup(func() {
		migrate(t, db, "up")
		exec(t, db, `DELETE FROM organizations WHERE id='org_goalretire'`)
		exec(t, db, `DELETE FROM users WHERE id='user_goalretire'`)
	})

	exec(t, db, `INSERT INTO users(id,email,email_verified,display_name,given_name)
		VALUES('user_goalretire','goal-retire@acme.test',true,'Goal','Retire')`)
	exec(t, db, `INSERT INTO organizations(id,name,slug,created_by_user_id)
		VALUES('org_goalretire','Goal Retire','goal-retire','user_goalretire')`)
	exec(t, db, `INSERT INTO cloud_repositories(id,organization_id,canonical_remote,origin,display_name)
		VALUES('repo_goalretire','org_goalretire','github.com/acme/goal-retire','remote','goal-retire')`)
	insertGoal := func(id, key string) {
		exec(t, db, `INSERT INTO goals(id,organization_id,cloud_repository_id,owner_user_id,goal_key,slug,title,
			origin,priority,version) VALUES($1,'org_goalretire','repo_goalretire','user_goalretire',$2,'retire',
			'Retire uploads','chat','none',1)`, id, key)
	}
	insertGoal("goal_retire_before", "EXE-1")
	exec(t, db, `INSERT INTO goal_runs(id,organization_id,goal_id,goal_version,attempt_no,trigger,phase,version)
		VALUES('run_retire_before','org_goalretire','goal_retire_before',1,1,'chat','planning',1)`)
	exec(t, db, `INSERT INTO retired_plans.goal_plan_links(goal_id,plan_id) VALUES('goal_retire_before','plan_1')`)

	migrateUpTo(t, db, 26)
	if tables := goalTables(t, db); tables != [3]bool{} {
		t.Fatalf("uploaded Goal tables survived 000026 (goals, goal_runs, goal_plan_links) = %v", tables)
	}

	migrateDownTo(t, db, 25)
	if tables := goalTables(t, db); tables != [3]bool{true, true, true} {
		t.Fatalf("rollback did not restore every table (goals, goal_runs, goal_plan_links) = %v", tables)
	}
	var rows int
	if err := db.QueryRow(`SELECT (SELECT count(*) FROM goals) + (SELECT count(*) FROM goal_runs)`).Scan(&rows); err != nil {
		t.Fatal(err)
	}
	if rows != 0 {
		t.Fatalf("rollback restored %d dropped rows; uploads are not authoritative", rows)
	}
	insertGoal("goal_retire_after", "EXE-2")
	exec(t, db, `INSERT INTO retired_plans.goal_plan_links(goal_id,plan_id) VALUES('goal_retire_after','plan_2')`)
	var planColumn bool
	if err := db.QueryRow(`SELECT EXISTS (
		SELECT 1 FROM information_schema.columns
		WHERE table_schema='public' AND table_name='goals' AND column_name='plan_id'
	)`).Scan(&planColumn); err != nil {
		t.Fatal(err)
	}
	if planColumn {
		t.Fatal("rollback must match 000025, where plan_id lives only in retired_plans")
	}
}

// goalTables reports whether goals, goal_runs and goal_plan_links exist.
func goalTables(t *testing.T, db *sql.DB) [3]bool {
	t.Helper()
	var tables [3]bool
	if err := db.QueryRow(`SELECT
		to_regclass('public.goals') IS NOT NULL,
		to_regclass('public.goal_runs') IS NOT NULL,
		to_regclass('retired_plans.goal_plan_links') IS NOT NULL`).Scan(&tables[0], &tables[1], &tables[2]); err != nil {
		t.Fatal(err)
	}
	return tables
}
