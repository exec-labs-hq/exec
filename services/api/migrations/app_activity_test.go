package migrations_test

import "testing"

func TestBaselineEnforcesActivityBoundsAndOwnership(t *testing.T) {
	db := migrationDB(t)
	migrate(t, db)
	exec(t, db, `INSERT INTO users(id,email,email_verified) VALUES('user_activityrt','activity@example.test',true)
		ON CONFLICT (id) DO NOTHING`)
	exec(t, db, `INSERT INTO app_activity(day,user_id,install_id,app_version,os,features)
		VALUES(DATE '2026-11-27','user_activityrt','11111111-1111-4111-8111-111111111111','0.4.1','macos',ARRAY['canvas'])`)
	exec(t, db, `INSERT INTO app_feature_first_use(user_id,feature,first_day)
		VALUES('user_activityrt','canvas',DATE '2026-11-27')`)

	for _, badVersion := range []string{"", "123456789012345678901234567890123"} {
		_, err := db.Exec(`INSERT INTO app_activity(day,user_id,install_id,app_version,os)
			VALUES(DATE '2026-11-27','user_activityrt','22222222-2222-4222-8222-222222222222',$1,'macos')`, badVersion)
		assertSQLState(t, err, "23514")
	}

	exec(t, db, `DELETE FROM users WHERE id='user_activityrt'`)
	var left int
	if err := db.QueryRow(`SELECT
		(SELECT count(*) FROM app_activity WHERE user_id='user_activityrt') +
		(SELECT count(*) FROM app_feature_first_use WHERE user_id='user_activityrt')`).Scan(&left); err != nil || left != 0 {
		t.Fatalf("activity rows left after user delete: %d %v", left, err)
	}

}
