package migrations_test

import (
	"context"
	"testing"

	"github.com/pressly/goose/v3"
)

// Inference metering history: 000019-000021 widen the single ledger table,
// 000022 splits it into request headers and meter lines. Old-shape rows are
// written at 000021, carried through 000022, and restored by its rollback.
func TestInferenceMeteringMigrationsPreserveEveryMeasurement(t *testing.T) {
	db := migrationDB(t)
	// 000034 cannot be rolled back, so start from the version before it.
	migrateUpTo(t, db, 33)
	migrateDownTo(t, db, 18)
	t.Cleanup(func() {
		migrate(t, db, "up")
		exec(t, db, `DELETE FROM users WHERE id='user_meteringrt'`)
	})
	migrateUpTo(t, db, 21)
	exec(t, db, `INSERT INTO users(id,email,email_verified) VALUES('user_meteringrt','metering@example.test',true)
		ON CONFLICT (id) DO NOTHING`)
	// 000021 shape: a gateway chat with an itemized cost, a desktop realtime
	// report, and a refused gateway call.
	exec(t, db, `INSERT INTO inference_requests(id,request_id,provider_request_id,user_id,ownership_epoch,capability,
		path,provider,model_requested,model_resolved,status,cost_source,cost_accuracy,cost_status,input_tokens,
		output_tokens,reasoning_tokens,total_tokens,total_cost_usd,input_cost_usd,output_cost_usd,total_ms,provider_usage)
		VALUES('11111111-1111-1111-1111-111111111111','11111111-1111-1111-1111-111111111111','gen-rt-chat',
		'user_meteringrt','user','completion','direct','openrouter','fast','anthropic/claude-haiku-4.5','ok','provider',
		'provider_reported','final',10,5,2,15,0.000035,0.00001,0.000025,900,'{"cost":0.000035}')`)
	exec(t, db, `INSERT INTO inference_requests(id,request_id,user_id,ownership_epoch,capability,path,provider,
		model_requested,status,cost_status,input_tokens,audio_input_tokens,audio_input_ms,total_cost_usd)
		VALUES('22222222-2222-2222-2222-222222222222','response_rt','user_meteringrt','legacy_user_only','realtime',
		'direct','openai','gpt-realtime','ok','unavailable',40,30,1500,0.01)`)
	exec(t, db, `INSERT INTO inference_requests(id,request_id,user_id,ownership_epoch,capability,path,provider,
		model_requested,status,error_code,cost_source,cost_accuracy,cost_status)
		VALUES('33333333-3333-3333-3333-333333333333','33333333-3333-3333-3333-333333333333','user_meteringrt','user',
		'completion','direct','openrouter','fast','error','invalid_request','provider','contract_calculated','final')`)

	// A cost the new schema cannot represent stops the migration instead of
	// being dropped; goose rolls the failed step back.
	exec(t, db, `INSERT INTO inference_requests(id,request_id,user_id,ownership_epoch,capability,path,provider,
		status,cost_source,cost_status,total_cost_usd) VALUES('44444444-4444-4444-4444-444444444444','local_rt',
		'user_meteringrt','user','completion','direct','anthropic','ok','local','final',1.5)`)
	if err := goose.UpToContext(context.Background(), db, ".", 22); err == nil {
		t.Fatal("000022 must refuse to drop a non-provider cost")
	}
	exec(t, db, `DELETE FROM inference_requests WHERE id='44444444-4444-4444-4444-444444444444'`)

	migrateUpTo(t, db, 22)
	headers := map[string]string{}
	rows, err := db.Query(`SELECT id::text, cost_state||'|'||COALESCE(trim_scale(cost_usd)::text,'NULL')||'|'||
		COALESCE(provider_request_id,'NULL')||'|'||COALESCE(duration_ms::text,'NULL')||'|'||provider_report::text
		FROM inference_requests WHERE user_id='user_meteringrt'`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	for rows.Next() {
		var id, value string
		if err := rows.Scan(&id, &value); err != nil {
			t.Fatal(err)
		}
		headers[id] = value
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	want := map[string]string{
		"11111111-1111-1111-1111-111111111111": `reported|0.000035|gen-rt-chat|900|{"cost": 0.000035}`,
		// The desktop's placeholder "0" marked unavailable is an unknown charge.
		"22222222-2222-2222-2222-222222222222": `unknown|NULL|response_rt|NULL|{}`,
		"33333333-3333-3333-3333-333333333333": `none|0|NULL|NULL|{}`,
	}
	for id, value := range want {
		if headers[id] != value {
			t.Errorf("header %s = %q, want %q", id, headers[id], value)
		}
	}
	var meters string
	if err := db.QueryRow(`SELECT string_agg(left(request_id::text,1)||':'||meter||'='||quantity||
		COALESCE('@'||trim_scale(cost_usd)::text,''), ' ' ORDER BY request_id, meter) FROM inference_usage
		WHERE request_id IN (SELECT id FROM inference_requests WHERE user_id='user_meteringrt')`).Scan(&meters); err != nil {
		t.Fatal(err)
	}
	if want := "1:input_tokens=10@0.00001 1:output_tokens=5@0.000025 1:reasoning_tokens=2 " +
		"2:input_audio_ms=1500 2:input_audio_tokens=30 2:input_tokens=40"; meters != want {
		t.Fatalf("meter lines = %q, want %q", meters, want)
	}

	migrateDownTo(t, db, 21)
	var restored string
	if err := db.QueryRow(`SELECT string_agg(request_id||'|'||cost_status||'|'||trim_scale(total_cost_usd)::text||'|'||
		input_tokens||'|'||output_tokens||'|'||total_tokens||'|'||audio_input_ms||'|'||trim_scale(input_cost_usd)::text,
		' ' ORDER BY request_id) FROM inference_requests WHERE user_id='user_meteringrt'`).Scan(&restored); err != nil {
		t.Fatal(err)
	}
	if want := "11111111-1111-1111-1111-111111111111|final|0.000035|10|5|15|0|0.00001 " +
		"33333333-3333-3333-3333-333333333333|final|0|0|0|0|0|0 " +
		"response_rt|unavailable|0|40|0|40|1500|0"; restored != want {
		t.Fatalf("rollback restored %q, want %q", restored, want)
	}
}

func TestInferenceMeteringRollbackRefusesUnrepresentableMeters(t *testing.T) {
	db := migrationDB(t)
	migrate(t, db, "up")
	t.Cleanup(func() { migrate(t, db, "up") })
	exec(t, db, `INSERT INTO users(id) VALUES('user_futuremeterrt')`)
	exec(t, db, `INSERT INTO inference_requests(id,user_id,capability,provider,status,cost_state,cost_usd)
		VALUES('55555555-5555-5555-5555-555555555555','user_futuremeterrt','completion','openrouter','ok','reported',0.01)`)
	exec(t, db, `INSERT INTO inference_usage(request_id,meter,unit,quantity)
		VALUES('55555555-5555-5555-5555-555555555555','image_count','image',1)`)

	if err := goose.DownToContext(context.Background(), db, ".", 21); err == nil {
		t.Fatal("rollback discarded a meter that the old schema cannot represent")
	}
	var quantity int64
	if err := db.QueryRow(`SELECT quantity FROM inference_usage
		WHERE request_id='55555555-5555-5555-5555-555555555555' AND meter='image_count'`).Scan(&quantity); err != nil {
		t.Fatal(err)
	}
	if quantity != 1 {
		t.Fatalf("failed rollback changed the future meter quantity to %d", quantity)
	}
}
