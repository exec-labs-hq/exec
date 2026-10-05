package migrations_test

import (
	"database/sql"
	"testing"
)

// 000027 drops the team-visible Loop read model. Loops are local to one Mac and
// nothing reads these tables, so the rollback restores the empty schema 000012
// left, ready for writes, without the dropped rows.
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
	if tables := loopTables(t, db); tables != [2]bool{} {
		t.Fatalf("Loop read model survived 000027 (loops, loop_run_summaries) = %v", tables)
	}

	migrateDownTo(t, db, 26)
	if tables := loopTables(t, db); tables != [2]bool{true, true} {
		t.Fatalf("rollback did not restore both tables (loops, loop_run_summaries) = %v", tables)
	}
	var rows int
	if err := db.QueryRow(`SELECT (SELECT count(*) FROM loops) + (SELECT count(*) FROM loop_run_summaries)`).Scan(&rows); err != nil {
		t.Fatal(err)
	}
	if rows != 0 {
		t.Fatalf("rollback restored %d dropped rows; the projection was never authoritative", rows)
	}
	insertLoop("loop_after")
	exec(t, db, `INSERT INTO loop_run_summaries(id,organization_id,loop_id,definition_version,trigger_kind,
		scheduled_for,status,version) VALUES('run_after','org_loopretire','loop_after',1,'schedule',now(),'queued',1)`)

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
