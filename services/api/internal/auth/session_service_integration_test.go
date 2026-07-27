package auth

import (
	"context"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/exec/api/internal/users"
	"os"
	"testing"
	"time"
)

func TestExchangeRotationRecoveryAndReuseRevocation(t *testing.T) {
	url := os.Getenv("EXEC_TEST_DATABASE_URL")
	if url == "" {
		t.Skip("EXEC_TEST_DATABASE_URL is not set")
	}
	ctx := context.Background()
	pool, e := pgxpool.New(ctx, url)
	if e != nil {
		t.Fatal(e)
	}
	defer pool.Close()
	now := time.Now().UTC()
	uid := uuid.New()
	_, e = pool.Exec(ctx, `INSERT INTO users(id,email,email_verified,status,created_at,updated_at)VALUES($1,$2,true,'active',$3,$3)`, uid, uuid.NewString()+"@example.com", now)
	if e != nil {
		t.Fatal(e)
	}
	defer pool.Exec(ctx, `DELETE FROM users WHERE id=$1`, uid)
	repo := NewRepository(pool)
	tx, _ := pool.Begin(ctx)
	code := "0123456789012345678901234567890123456789012"
	_ = repo.CreateLoginCode(ctx, tx, LoginCode{ID: uuid.New(), UserID: uid, CodeHash: HashSecret(code), ExpiresAt: now.Add(time.Minute), CreatedAt: now})
	_ = tx.Commit(ctx)
	tokens := NewAccessTokens("01234567890123456789012345678901", 15*time.Minute)
	tokens.now = func() time.Time { return now }
	s := NewSessionService(repo, users.NewRepository(pool), tokens, 30*24*time.Hour, 90*24*time.Hour)
	s.now = func() time.Time { return now }
	first, e := s.Exchange(ctx, code, "device", "test")
	if e != nil {
		t.Fatal(e)
	}
	second, e := s.Refresh(ctx, first.RefreshToken)
	if e != nil {
		t.Fatal(e)
	}
	third, e := s.Refresh(ctx, first.RefreshToken)
	if e != nil {
		t.Fatalf("previous-token recovery failed: %v", e)
	}
	if second.RefreshToken == third.RefreshToken {
		t.Fatal("recovery did not rotate")
	}
	s.now = func() time.Time { return now.Add(31 * time.Second) }
	tokens.now = s.now
	if _, e = s.Refresh(ctx, first.RefreshToken); e != ErrInvalidRefresh {
		t.Fatalf("reuse error=%v", e)
	}
	sid, _, _ := parseRefresh(third.RefreshToken)
	tx, _ = pool.Begin(ctx)
	sess, _ := repo.GetSessionForUpdate(ctx, tx, sid)
	_ = tx.Rollback(ctx)
	if sess.RevokedAt == nil {
		t.Fatal("reuse did not revoke session")
	}
}
