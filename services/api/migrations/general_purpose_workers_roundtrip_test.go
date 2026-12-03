package migrations_test

import "testing"

func TestBaselineAcceptsAllBuiltinWorkerRoles(t *testing.T) {
	db := migrationDB(t)
	migrate(t, db)
	exec(t, db, `INSERT INTO users(id,email,email_verified,display_name,given_name)
		VALUES('user_gpw','gpw@acme.test',true,'G','P')`)

	for _, role := range []string{
		"builtin_planner", "builtin_implementer", "builtin_reviewer", "builtin_investigator",
		"builtin_writer", "builtin_analyst", "builtin_designer", "builtin_verifier",
	} {
		exec(t, db, `INSERT INTO orchestration_builtin_role_candidates
			(user_id,role_id,position,interface_mode,harness_id)
			VALUES('user_gpw',$1,0,'terminal','codex')`, role)
	}
	_, err := db.Exec(`INSERT INTO orchestration_builtin_role_candidates
		(user_id,role_id,position,interface_mode,harness_id)
		VALUES('user_gpw','builtin_unknown',0,'managed','codex')`)
	assertSQLState(t, err, "23514")
}
