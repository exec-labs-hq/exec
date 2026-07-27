package users_test

import (
	"context"
	"os"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/exec/api/internal/users"
)

func TestRepositoryLifecycle(t *testing.T) {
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

	id := uuid.New()
	defer pool.Exec(ctx, `DELETE FROM users WHERE id=$1`, id)
	r := users.NewRepository(pool)
	now := time.Now().UTC().Truncate(time.Microsecond)
	u, err := r.Create(ctx, pool, users.CreateParams{ID: id, Email: " USER@Example.com ", EmailVerified: true, DisplayName: "User", Locale: "en"}, now)
	if err != nil {
		t.Fatal(err)
	}
	if u.Email != "user@example.com" {
		t.Fatalf("email = %q", u.Email)
	}

	name := "Preferred"
	locale := "en-GB"
	u, err = r.UpdateOwnedProfile(ctx, id, users.OwnedProfilePatch{DisplayName: &name, Locale: &locale}, now.Add(time.Second))
	if err != nil {
		t.Fatal(err)
	}
	if u.DisplayName != name || u.Locale != locale {
		t.Fatalf("unexpected profile: %+v", u)
	}

	if err := r.SoftDeleteAndRevoke(ctx, id, now.Add(2*time.Second)); err != nil {
		t.Fatal(err)
	}
	if err := r.SoftDeleteAndRevoke(ctx, id, now.Add(3*time.Second)); err != nil {
		t.Fatalf("delete must be idempotent: %v", err)
	}
	if _, err := r.GetActiveByID(ctx, id); err != users.ErrNotFound {
		t.Fatalf("get deleted error = %v", err)
	}
}
