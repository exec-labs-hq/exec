package migrations_test

import "testing"

func TestBaselinePreservesPreciseInferenceMeteringAndScopedProviderIDs(t *testing.T) {
	db := migrationDB(t)
	migrate(t, db)
	exec(t, db, `INSERT INTO users(id) VALUES ('user_meter1'), ('user_meter2')`)
	const request = `INSERT INTO inference_requests
		(id,user_id,capability,provider,provider_request_id,status,cost_usd,cost_state)
		VALUES($1,$2,'transcribe','openrouter','same-provider-id','partial',$3,$4)`
	exec(t, db, request, "00000000-0000-4000-8000-000000000001", "user_meter1", "0.000019800001", "reported")
	exec(t, db, request, "00000000-0000-4000-8000-000000000002", "user_meter2", nil, "unknown")

	_, err := db.Exec(request, "00000000-0000-4000-8000-000000000003", "user_meter1", "0.1", "reported")
	assertSQLState(t, err, "23505")
	_, err = db.Exec(request, "00000000-0000-4000-8000-000000000003", "user_meter2", nil, "reported")
	assertSQLState(t, err, "23514")

	exec(t, db, `INSERT INTO inference_usage(request_id,meter,unit,quantity,cost_usd)
		VALUES('00000000-0000-4000-8000-000000000001','input_audio_ms','millisecond',900,0.000019800001)`)
	var actual string
	if err := db.QueryRow(`SELECT r.cost_usd::text || '/' || u.cost_usd::text
		FROM inference_requests r JOIN inference_usage u ON u.request_id=r.id
		WHERE r.user_id='user_meter1'`).Scan(&actual); err != nil || actual != "0.000019800001/0.000019800001" {
		t.Fatalf("stored cost precision: %q %v", actual, err)
	}

	exec(t, db, `DELETE FROM users WHERE id='user_meter1'`)
	var left int
	if err := db.QueryRow(`SELECT count(*) FROM inference_usage`).Scan(&left); err != nil || left != 0 {
		t.Fatalf("metering rows left after account hard delete: %d %v", left, err)
	}
}
