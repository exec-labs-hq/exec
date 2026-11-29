package migrations_test

import (
	"testing"
)

// 000034 removes organizations. It keeps what belongs to a person (usage,
// activity), discards what an organization owned, and cannot be rolled back.
func TestRemoveOrganizationsKeepsPersonalDataAndDiscardsOrganizationData(t *testing.T) {
	db := migrationDB(t)
	migrateUpTo(t, db, 33)

	exec(t, db, `INSERT INTO users(id,email,email_verified,display_name,given_name)
		VALUES('user_removeorg','removeorg@example.test',true,'Remove','Org')`)
	exec(t, db, `INSERT INTO organizations(id,name,slug,created_by_user_id)
		VALUES('org_removeorg','Remove Org','remove-org','user_removeorg')`)
	exec(t, db, `INSERT INTO orchestration_settings(organization_id,open_tabs_in_background,delegation_enabled)
		VALUES('org_removeorg',true,true)`)
	exec(t, db, `INSERT INTO orchestration_skills(id,organization_id,name,slug,body)
		VALUES('skill_removeorg','org_removeorg','Skill','skill','body')`)
	exec(t, db, `INSERT INTO inference_requests(id,user_id,organization_id,ownership_epoch,capability,provider,status)
		VALUES('33333333-3333-3333-3333-333333333333','user_removeorg','org_removeorg','organization','completion','openrouter','ok')`)
	exec(t, db, `INSERT INTO app_activity(day,user_id,install_id,organization_id,app_version,os)
		VALUES(DATE '2026-11-27','user_removeorg','11111111-1111-4111-8111-111111111111','org_removeorg','1.0.0','macos')`)

	migrateUp(t, db)

	var usageRows, activityRows, settings, skills int
	if err := db.QueryRow(`SELECT
		(SELECT count(*) FROM inference_requests WHERE user_id='user_removeorg'),
		(SELECT count(*) FROM app_activity WHERE user_id='user_removeorg'),
		(SELECT count(*) FROM orchestration_settings),
		(SELECT count(*) FROM orchestration_skills)`).Scan(&usageRows, &activityRows, &settings, &skills); err != nil {
		t.Fatal(err)
	}
	if usageRows != 1 || activityRows != 1 {
		t.Fatalf("personal data lost: usage=%d activity=%d, want 1 and 1", usageRows, activityRows)
	}
	if settings != 0 || skills != 0 {
		t.Fatalf("organization-owned configuration survived: settings=%d skills=%d", settings, skills)
	}

	for _, table := range []string{
		"organizations", "organization_memberships", "organization_invitations", "organization_domains",
		"organization_audit_events", "organization_mutations", "cloud_repositories", "loops",
		"loop_run_summaries", "retired_plans.plans",
	} {
		var exists bool
		if err := db.QueryRow(`SELECT to_regclass($1) IS NOT NULL`, table).Scan(&exists); err != nil {
			t.Fatal(err)
		}
		if exists {
			t.Errorf("table %s still exists", table)
		}
	}
	var leftovers int
	if err := db.QueryRow(`SELECT count(*) FROM information_schema.columns
		WHERE table_schema='public' AND (column_name ILIKE '%org%' OR column_name='ownership_epoch')`).Scan(&leftovers); err != nil {
		t.Fatal(err)
	}
	if leftovers != 0 {
		t.Fatalf("%d organization columns remain", leftovers)
	}

	// Configuration is now owned by the user and removed with them.
	exec(t, db, `INSERT INTO orchestration_settings(user_id,open_tabs_in_background,delegation_enabled)
		VALUES('user_removeorg',true,true)`)
	exec(t, db, `DELETE FROM users WHERE id='user_removeorg'`)
	if err := db.QueryRow(`SELECT count(*) FROM orchestration_settings`).Scan(&settings); err != nil || settings != 0 {
		t.Fatalf("deleting the user must delete their settings: %d %v", settings, err)
	}

	migrateDownExpectingFailure(t, db, 33)
}
