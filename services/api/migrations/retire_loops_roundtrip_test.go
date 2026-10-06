package migrations_test

import (
	"database/sql"
	"testing"
)

// The first retirement release removes cloud readers and writers while keeping
// the schema usable by older API instances throughout rollout and rollback.
func TestLoopReadModelRetirementRoundTrip(t *testing.T) {
	db := migrationDB(t)
	migrateUpTo(t, db, 26)
	t.Cleanup(func() {
		migrate(t, db, "up")
		exec(t, db, `DELETE FROM organizations WHERE id='org_loopretire'`)
		exec(t, db, `DELETE FROM users WHERE id='user_loopretire'`)
	})

	exec(t, db, `INSERT INTO users(id,email,email_verified,display_name,given_name)
		VALUES('user_loopretire','loop-retire@acme.test',true,'Loop','Retire')`)
	exec(t, db, `INSERT INTO organizations(id,name,slug,created_by_user_id)
		VALUES('org_loopretire','Loop Retire','loop-retire','user_loopretire')`)
	exec(t, db, `INSERT INTO cloud_repositories(id,organization_id,canonical_remote,origin,display_name)
		VALUES('repo_loopretire','org_loopretire','github.com/acme/loop-retire','remote','loop-retire')`)
	insertLoop := func(id string) {
		exec(t, db, `INSERT INTO loops(id,organization_id,cloud_repository_id,owner_user_id,name,objective,
			loop_type,state,schedule_local_time,schedule_weekdays,schedule_timezone,max_run_seconds,version)
			VALUES($1,'org_loopretire','repo_loopretire','user_loopretire','Nightly','Keep CI green',
			'scheduled','enabled','07:00',127,'UTC',3600,1)`, id)
	}
	insertLoop("loop_before")
	exec(t, db, `INSERT INTO loop_run_summaries(id,organization_id,loop_id,definition_version,trigger_kind,
		scheduled_for,status,version) VALUES('run_before','org_loopretire','loop_before',1,'schedule',now(),'queued',1)`)

	migrateUpTo(t, db, 27)
	if tables := loopTables(t, db); tables != [2]bool{true, true} {
		t.Fatalf("mixed-version rollout lost Loop tables (loops, loop_run_summaries) = %v", tables)
	}
	// Older API instances can still read, update, and write their existing schema.
	exec(t, db, `UPDATE loops SET state='paused',version=2 WHERE id='loop_before'`)
	exec(t, db, `UPDATE loop_run_summaries SET status='stopped',version=2 WHERE id='run_before'`)
	insertLoop("loop_after")
	exec(t, db, `INSERT INTO loop_run_summaries(id,organization_id,loop_id,definition_version,trigger_kind,
		scheduled_for,status,version) VALUES('run_after','org_loopretire','loop_after',1,'schedule',now(),'queued',1)`)

	migrateDownTo(t, db, 26)
	if tables := loopTables(t, db); tables != [2]bool{true, true} {
		t.Fatalf("rollback lost Loop tables (loops, loop_run_summaries) = %v", tables)
	}
	var loops, runs int
	if err := db.QueryRow(`SELECT
		(SELECT count(*) FROM loops WHERE organization_id='org_loopretire'),
		(SELECT count(*) FROM loop_run_summaries WHERE organization_id='org_loopretire')`).Scan(&loops, &runs); err != nil {
		t.Fatal(err)
	}
	if loops != 2 || runs != 2 {
		t.Fatalf("rollback lost projected rows: loops=%d runs=%d", loops, runs)
	}
	var state, status string
	var loopVersion, runVersion int
	if err := db.QueryRow(`SELECT l.state,l.version,r.status,r.version
		FROM loops l JOIN loop_run_summaries r ON r.loop_id=l.id
		WHERE l.id='loop_before' AND r.id='run_before'`).Scan(&state, &loopVersion, &status, &runVersion); err != nil {
		t.Fatal(err)
	}
	if state != "paused" || status != "stopped" || loopVersion != 2 || runVersion != 2 {
		t.Fatalf("rollback changed legacy updates: %s/%d %s/%d", state, loopVersion, status, runVersion)
	}

	// Rolling 000026 back as well needs the composite repository key it points at.
	migrateDownTo(t, db, 25)
	migrateUpTo(t, db, 27)
}

func loopTables(t *testing.T, db *sql.DB) [2]bool {
	t.Helper()
	var tables [2]bool
	if err := db.QueryRow(`SELECT
		to_regclass('public.loops') IS NOT NULL,
		to_regclass('public.loop_run_summaries') IS NOT NULL`).Scan(&tables[0], &tables[1]); err != nil {
		t.Fatal(err)
	}
	return tables
}
