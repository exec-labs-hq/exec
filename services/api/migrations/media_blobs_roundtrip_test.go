package migrations_test

import "testing"

func TestBaselineEnforcesMediaBlobIntegrityAndLifetime(t *testing.T) {
	db := migrationDB(t)
	migrate(t, db)
	exec(t, db, `INSERT INTO users(id,email,email_verified) VALUES('user_blobsrt','blobs@example.test',true)
		ON CONFLICT (id) DO NOTHING`)
	exec(t, db, `INSERT INTO inference_idempotency(user_id,idempotency_key,request_digest,claim_id,state,expires_at)
		VALUES('user_blobsrt','image:0123456789abcdef0123456789abcdef',repeat('a',64),
		'11111111-1111-4111-8111-111111111111','pending',now()+interval '1 day')`)
	exec(t, db, `INSERT INTO media_blobs(user_id,idempotency_key,claim_id,ordinal,media_type,sha256,size_bytes,content)
		VALUES('user_blobsrt','image:0123456789abcdef0123456789abcdef','11111111-1111-4111-8111-111111111111',
		0,'image/png',repeat('b',64),3,'\x010203')`)
	// The size must describe the bytes, and a row cannot be rewritten.
	if _, err := db.Exec(`INSERT INTO media_blobs(user_id,idempotency_key,claim_id,ordinal,media_type,sha256,size_bytes,content)
		VALUES('user_blobsrt','image:0123456789abcdef0123456789abcdef','11111111-1111-4111-8111-111111111111',
		1,'image/png',repeat('b',64),9,'\x010203')`); err == nil {
		t.Fatal("a size that does not match the bytes must be refused")
	}
	if _, err := db.Exec(`UPDATE media_blobs SET media_type='image/gif' WHERE user_id='user_blobsrt'`); err == nil {
		t.Fatal("stored images are immutable")
	}
	// Deleting the record takes its bytes with it.
	exec(t, db, `DELETE FROM inference_idempotency WHERE user_id='user_blobsrt'`)
	var left int
	if err := db.QueryRow(`SELECT count(*) FROM media_blobs WHERE user_id='user_blobsrt'`).Scan(&left); err != nil || left != 0 {
		t.Fatalf("blobs left after their record went: %d %v", left, err)
	}
}
