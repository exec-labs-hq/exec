package migrations_test

import "testing"

// 000017 is deliberately additive. Its rollback removes only the projection
// tables, and applying it again must restore a valid isolated schema.
func TestGoalsMigrationRoundTrip(t *testing.T) {
	db := migrationDB(t)
	migrate(t, db, "up")
	t.Cleanup(func() { migrate(t, db, "up") })

	if _, err := db.Exec(`INSERT INTO users(id,email,email_verified,display_name,given_name)
		VALUES('user_goal_rt','goal-rt@acme.test',true,'Goal','Goal') ON CONFLICT (id) DO NOTHING`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO organizations(id,name,slug,created_by_user_id)
		VALUES('org_goal_rt','Goal Round Trip','goal-round-trip','user_goal_rt') ON CONFLICT (id) DO NOTHING`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO cloud_repositories(id,organization_id,canonical_remote,origin,display_name)
		VALUES('repo_goal_rt','org_goal_rt','github.com/acme/goals','remote','goals') ON CONFLICT (id) DO NOTHING`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO goals(id,organization_id,cloud_repository_id,owner_user_id,goal_key,slug,title,
		origin,priority,version) VALUES('goal_rt','org_goal_rt','repo_goal_rt','user_goal_rt','EXE-1','goal-round-trip',
		'Goal round trip','chat','none',1)`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO goal_runs(id,organization_id,goal_id,goal_version,attempt_no,trigger,phase,version)
		VALUES('goal_run_rt','org_goal_rt','goal_rt',1,1,'chat','planning',1)`); err != nil {
		t.Fatal(err)
	}

	migrate(t, db, "down")
	var goals, runs *string
	if err := db.QueryRow(`SELECT to_regclass('public.goals'), to_regclass('public.goal_runs')`).Scan(&goals, &runs); err != nil {
		t.Fatal(err)
	}
	if goals != nil || runs != nil {
		t.Fatalf("goal projection tables survived down migration: goals=%v goal_runs=%v", goals, runs)
	}

	migrate(t, db, "up")
	if _, err := db.Exec(`INSERT INTO goals(id,organization_id,cloud_repository_id,owner_user_id,goal_key,slug,title,
		origin,priority,version) VALUES('goal_rt_after','org_goal_rt','repo_goal_rt','user_goal_rt','EXE-2','goal-after',
		'Goal after rollback','chat','none',1)`); err != nil {
		t.Fatalf("goals schema did not recover after round trip: %v", err)
	}

	_, _ = db.Exec(`DELETE FROM goals WHERE organization_id='org_goal_rt'`)
	_, _ = db.Exec(`DELETE FROM cloud_repositories WHERE id='repo_goal_rt'`)
	_, _ = db.Exec(`DELETE FROM organizations WHERE id='org_goal_rt'`)
	_, _ = db.Exec(`DELETE FROM users WHERE id='user_goal_rt'`)
}
