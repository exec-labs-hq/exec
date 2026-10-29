package migrations_test

import (
	"database/sql"
	"testing"
)

func builtinRouteCount(t *testing.T, db *sql.DB, org string) int {
	t.Helper()
	var n int
	if err := db.QueryRow(`SELECT count(*) FROM orchestration_builtin_role_candidates
		WHERE organization_id=$1`, org).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

// 30 widens only the role_id CHECK. Customized routes survive the way up, and
// the way down removes only the four new roles' rows before restoring the CHECK.
func TestGeneralPurposeBuiltinWorkersRoundTrip(t *testing.T) {
	db := migrationDB(t)
	migrateUpTo(t, db, 29)
	exec(t, db, `INSERT INTO users(id,email,email_verified,display_name,given_name)
		VALUES('user_gpw','gpw@acme.test',true,'G','P')`)
	exec(t, db, `INSERT INTO organizations(id,name,slug,created_by_user_id)
		VALUES('org_gpw','GPW','gpw','user_gpw')`)
	if _, err := db.Exec(`INSERT INTO orchestration_builtin_role_candidates
		(organization_id,role_id,position,interface_mode,harness_id)
		VALUES('org_gpw','builtin_writer',0,'managed','codex')`); err == nil {
		t.Fatal("writer must be rejected before 30")
	}
	exec(t, db, `INSERT INTO orchestration_builtin_role_candidates
		(organization_id,role_id,position,interface_mode,harness_id,model_id,model_effort)
		VALUES('org_gpw','builtin_planner',0,'managed','claude_code','opus','high')`)

	migrateUpTo(t, db, 30)
	for _, role := range []string{"builtin_writer", "builtin_analyst", "builtin_designer", "builtin_verifier"} {
		exec(t, db, `INSERT INTO orchestration_builtin_role_candidates
			(organization_id,role_id,position,interface_mode,harness_id)
			VALUES('org_gpw',$1,0,'terminal','codex')`, role)
	}
	if _, err := db.Exec(`INSERT INTO orchestration_builtin_role_candidates
		(organization_id,role_id,position,interface_mode,harness_id)
		VALUES('org_gpw','builtin_unknown',0,'managed','codex')`); err == nil {
		t.Fatal("unknown role must be rejected")
	}
	var model, effort string
	if err := db.QueryRow(`SELECT model_id, model_effort FROM orchestration_builtin_role_candidates
		WHERE organization_id='org_gpw' AND role_id='builtin_planner'`).Scan(&model, &effort); err != nil {
		t.Fatal(err)
	}
	if model != "opus" || effort != "high" {
		t.Fatalf("customized route changed: %s/%s", model, effort)
	}

	migrateDownTo(t, db, 29)
	if n := builtinRouteCount(t, db, "org_gpw"); n != 1 {
		t.Fatalf("down must keep only the original role row, got %d", n)
	}
	if _, err := db.Exec(`INSERT INTO orchestration_builtin_role_candidates
		(organization_id,role_id,position,interface_mode,harness_id)
		VALUES('org_gpw','builtin_verifier',0,'managed','codex')`); err == nil {
		t.Fatal("old CHECK must be restored on rollback")
	}
	migrate(t, db, "up")
}
