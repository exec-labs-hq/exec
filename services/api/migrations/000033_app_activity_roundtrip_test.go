package migrations_test

import "testing"

// 000033 adds app_activity and app_feature_first_use, enforcing field bounds and cascading on hard delete.
func TestAppActivityMigrationRoundTrips(t *testing.T) {
	db := migrationDB(t)
	// 000034 cannot be rolled back, so start from the version before it.
	migrateUpTo(t, db, 33)
	migrateDownTo(t, db, 32)
	t.Cleanup(func() {
		migrate(t, db, "up")
		exec(t, db, `DELETE FROM users WHERE id='user_activityrt'`)
	})

	for _, table := range []string{"app_activity", "app_feature_first_use"} {
		var present bool
		if err := db.QueryRow(`SELECT to_regclass($1) IS NOT NULL`, table).Scan(&present); err != nil || present {
			t.Fatalf("%s must not exist at 000032: %v %v", table, present, err)
		}
	}

	migrateUpTo(t, db, 33)
	exec(t, db, `INSERT INTO users(id,email,email_verified) VALUES('user_activityrt','activity@example.test',true)
		ON CONFLICT (id) DO NOTHING`)
	exec(t, db, `INSERT INTO app_activity(day,user_id,install_id,organization_id,app_version,os,features)
		VALUES(DATE '2026-11-27','user_activityrt','11111111-1111-4111-8111-111111111111','org_abc','0.4.1','macos',ARRAY['canvas'])`)
	exec(t, db, `INSERT INTO app_feature_first_use(user_id,feature,first_day)
		VALUES('user_activityrt','canvas',DATE '2026-11-27')`)

	for name, badOrg := range map[string]string{
		"empty organization_id": "",
		"long organization_id":  "ooooooooooooooooooooooooooooooooooooooooooooooooooooooooooooooooo",
	} {
		if _, err := db.Exec(`INSERT INTO app_activity(day,user_id,install_id,organization_id,app_version,os)
			VALUES(DATE '2026-11-27','user_activityrt','22222222-2222-4222-8222-222222222222',$1,'0.4.1','macos')`, badOrg); err == nil {
			t.Fatalf("%s must be refused by schema check", name)
		}
	}

	exec(t, db, `DELETE FROM users WHERE id='user_activityrt'`)
	var left int
	if err := db.QueryRow(`SELECT
		(SELECT count(*) FROM app_activity WHERE user_id='user_activityrt') +
		(SELECT count(*) FROM app_feature_first_use WHERE user_id='user_activityrt')`).Scan(&left); err != nil || left != 0 {
		t.Fatalf("activity rows left after user delete: %d %v", left, err)
	}

	migrateDownTo(t, db, 32)
	for _, table := range []string{"app_activity", "app_feature_first_use"} {
		var present bool
		if err := db.QueryRow(`SELECT to_regclass($1) IS NOT NULL`, table).Scan(&present); err != nil || present {
			t.Fatalf("rollback must drop %s: %v %v", table, present, err)
		}
	}
	migrateUpTo(t, db, 33)
}
