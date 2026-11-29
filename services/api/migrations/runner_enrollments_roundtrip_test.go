package migrations_test

import (
	"bytes"
	"testing"
)

// 000034 adds runner_enrollments and runner_challenges, enforcing Ed25519 key length,
// active-instance uniqueness, challenge purpose checks, and user hard-delete cascades.
func TestRunnerEnrollmentsMigrationRoundTrips(t *testing.T) {
	db := migrationDB(t)
	migrate(t, db, "up")
	migrateDownTo(t, db, 33)
	t.Cleanup(func() {
		migrate(t, db, "up")
		exec(t, db, `DELETE FROM users WHERE id='user_runnersrt'`)
	})

	for _, table := range []string{"runner_enrollments", "runner_challenges"} {
		var present bool
		if err := db.QueryRow(`SELECT to_regclass($1) IS NOT NULL`, table).Scan(&present); err != nil || present {
			t.Fatalf("%s must not exist at 000033: %v %v", table, present, err)
		}
	}

	migrateUpTo(t, db, 34)
	exec(t, db, `INSERT INTO users(id,email,email_verified) VALUES('user_runnersrt','runners@example.test',true)
		ON CONFLICT (id) DO NOTHING`)

	pubKey := bytes.Repeat([]byte{0x42}, 32)
	exec(t, db, `INSERT INTO runner_enrollments(
		id,user_id,organization_id,host_id,runner_instance_id,public_key_ed25519,
		key_fingerprint,bootstrap_challenge_sha256,claim_code_sha256,claim_expires_at
	) VALUES(
		'enr_rt1','user_runnersrt','org_rt1','host_rt1','inst_rt1',$1,
		'SHA256:fp','boot_sha','claim_sha',NOW() + INTERVAL '5 minutes'
	)`, pubKey)

	if _, err := db.Exec(`INSERT INTO runner_enrollments(
		id,user_id,host_id,runner_instance_id,public_key_ed25519,
		key_fingerprint,bootstrap_challenge_sha256,claim_expires_at
	) VALUES(
		'enr_dup','user_runnersrt','host_rt1','inst_rt1',$1,'SHA256:fp','boot_sha',NOW() + INTERVAL '5 minutes'
	)`, pubKey); err == nil {
		t.Fatal("duplicate active (user_id, runner_instance_id) must be refused")
	}

	if _, err := db.Exec(`INSERT INTO runner_enrollments(
		id,user_id,host_id,runner_instance_id,public_key_ed25519,
		key_fingerprint,bootstrap_challenge_sha256,claim_expires_at
	) VALUES(
		'enr_badkey','user_runnersrt','host_rt1','inst_rt2',$1,'SHA256:fp','boot_sha',NOW() + INTERVAL '5 minutes'
	)`, pubKey[:31]); err == nil {
		t.Fatal("non-32-byte public_key_ed25519 must be refused")
	}

	exec(t, db, `INSERT INTO runner_challenges(id,enrollment_id,purpose,nonce,expires_at)
		VALUES('rch_rt1','enr_rt1','claim','nonce_1',NOW() + INTERVAL '1 minute')`)
	if _, err := db.Exec(`INSERT INTO runner_challenges(id,enrollment_id,purpose,nonce,expires_at)
		VALUES('rch_bad','enr_rt1','other','nonce_2',NOW() + INTERVAL '1 minute')`); err == nil {
		t.Fatal("invalid challenge purpose must be refused")
	}

	exec(t, db, `UPDATE runner_enrollments SET revoked_at = NOW() WHERE id = 'enr_rt1'`)
	exec(t, db, `INSERT INTO runner_enrollments(
		id,user_id,host_id,runner_instance_id,public_key_ed25519,
		key_fingerprint,bootstrap_challenge_sha256,claim_expires_at,identity_generation
	) VALUES(
		'enr_rt2','user_runnersrt','host_rt1','inst_rt1',$1,'SHA256:fp','boot_sha',NOW() + INTERVAL '5 minutes',2
	)`, pubKey)

	exec(t, db, `DELETE FROM users WHERE id='user_runnersrt'`)
	var remaining int
	if err := db.QueryRow(`SELECT
		(SELECT count(*) FROM runner_enrollments WHERE user_id='user_runnersrt') +
		(SELECT count(*) FROM runner_challenges WHERE enrollment_id IN ('enr_rt1','enr_rt2'))`).Scan(&remaining); err != nil || remaining != 0 {
		t.Fatalf("runner rows left after user delete: %d %v", remaining, err)
	}

	migrateDownTo(t, db, 33)
	for _, table := range []string{"runner_enrollments", "runner_challenges"} {
		var present bool
		if err := db.QueryRow(`SELECT to_regclass($1) IS NOT NULL`, table).Scan(&present); err != nil || present {
			t.Fatalf("rollback must drop %s: %v %v", table, present, err)
		}
	}
	migrateUpTo(t, db, 34)
}

func TestRunnerChallengeRetentionIndexesRoundTrip(t *testing.T) {
	db := migrationDB(t)
	migrate(t, db, "up")
	t.Cleanup(func() { migrate(t, db, "up") })
	indexes := []string{
		"runner_challenges_expiry_idx",
		"runner_challenges_consumed_idx",
		"runner_challenges_active_enrollment_idx",
	}
	assertIndexes := func(want bool) {
		t.Helper()
		for _, index := range indexes {
			var valid bool
			err := db.QueryRow(`SELECT EXISTS (
				SELECT 1 FROM pg_index WHERE indexrelid = to_regclass($1) AND indisvalid
			)`, index).Scan(&valid)
			if err != nil || valid != want {
				t.Fatalf("index %s: valid=%t, want=%t, error=%v", index, valid, want, err)
			}
		}
	}
	assertIndexes(true)
	migrateDownTo(t, db, 34)
	assertIndexes(false)
	migrateUpTo(t, db, 35)
	assertIndexes(true)
}
