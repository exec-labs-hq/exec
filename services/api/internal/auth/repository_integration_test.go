package auth_test

import (
	"context"
	"os"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/exec/api/internal/auth"
)

func TestLoginCodeConsumedOnce(t *testing.T) {
	url := os.Getenv("EXEC_TEST_DATABASE_URL")
	if url == "" {
		t.Skip("EXEC_TEST_DATABASE_URL is not set")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()

	userID, codeID := uuid.New(), uuid.New()
	now := time.Now().UTC()
	_, err = pool.Exec(ctx, `INSERT INTO users(id,email,email_verified,status,created_at,updated_at) VALUES($1,$2,true,'active',$3,$3)`, userID, uuid.NewString()+"@example.com", now)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Exec(ctx, `DELETE FROM users WHERE id=$1`, userID)

	r := auth.NewRepository(pool)
	tx, _ := pool.Begin(ctx)
	hash := make([]byte, 32)
	hash[0] = 7
	if err := r.CreateLoginCode(ctx, tx, auth.LoginCode{ID: codeID, UserID: userID, CodeHash: hash, ExpiresAt: now.Add(time.Minute), CreatedAt: now}); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}

	tx, _ = pool.Begin(ctx)
	got, err := r.ConsumeLoginCode(ctx, tx, hash, now)
	if err != nil || got != userID {
		t.Fatalf("consume = %v, %v", got, err)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}

	tx, _ = pool.Begin(ctx)
	defer tx.Rollback(ctx)
	if _, err := r.ConsumeLoginCode(ctx, tx, hash, now); err != auth.ErrNotFound {
		t.Fatalf("replay error = %v", err)
	}
}
