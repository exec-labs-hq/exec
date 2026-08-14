package users

import (
	"context"
	"os"
	"strconv"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

func TestUpsertFromClaimsCreatesMissingUserWithoutResurrectingDeletedMirror(t *testing.T) {
	databaseURL := os.Getenv("EXEC_TEST_DATABASE_URL")
	if databaseURL == "" {
		t.Skip("EXEC_TEST_DATABASE_URL is not set")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, databaseURL)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	repository := NewRepository(pool)
	userID := "user_claims" + strconv.FormatInt(time.Now().UnixNano(), 10)
	defer pool.Exec(ctx, `DELETE FROM users WHERE id=$1`, userID)

	if err := repository.UpsertFromClaims(ctx, userID); err != nil {
		t.Fatal(err)
	}
	profileUpdatedAt := time.Date(2026, time.January, 2, 3, 4, 5, 0, time.UTC)
	if _, err := pool.Exec(ctx, `UPDATE users SET email='person@example.com',display_name='Person',deleted_at=now(),updated_at=$2 WHERE id=$1`, userID, profileUpdatedAt); err != nil {
		t.Fatal(err)
	}
	if err := repository.UpsertFromClaims(ctx, userID); err != nil {
		t.Fatal(err)
	}

	var email, displayName string
	var active bool
	var updatedAt time.Time
	if err := pool.QueryRow(ctx, `SELECT email,display_name,deleted_at IS NULL,updated_at FROM users WHERE id=$1`, userID).Scan(&email, &displayName, &active, &updatedAt); err != nil {
		t.Fatal(err)
	}
	if email != "person@example.com" || displayName != "Person" || active || !updatedAt.Equal(profileUpdatedAt) {
		t.Fatalf("deleted user = email %q, display name %q, active %v, updated at %s", email, displayName, active, updatedAt)
	}
}
