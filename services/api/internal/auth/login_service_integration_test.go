package auth

import (
	"context"
	"os"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/exec/api/internal/users"
)

type fakeGoogle struct {
	claims GoogleClaims
	err    error
}

func (f fakeGoogle) AuthURL(state, challenge, nonce string) string {
	return "https://google.test/auth?state=" + state
}
func (f fakeGoogle) Exchange(context.Context, string, string, string) (GoogleClaims, error) {
	return f.claims, f.err
}

func TestCompleteGoogleLoginDoesNotDuplicateIdentity(t *testing.T) {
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
	sub := uuid.NewString()
	email := uuid.NewString() + "@example.com"
	g := fakeGoogle{claims: GoogleClaims{Issuer: GoogleIssuer, Subject: sub, Email: email, EmailVerified: true, Name: "Test", Nonce: "nonce"}}
	s := NewLoginService(NewRepository(pool), users.NewRepository(pool), g)
	flow := Flow{Verifier: "verifier", Nonce: "nonce"}
	for i := 0; i < 2; i++ {
		if _, err := s.ExchangeGoogle(ctx, "code", flow); err != nil {
			t.Fatal(err)
		}
	}
	var usersCount, identityCount int
	if err := pool.QueryRow(ctx, `SELECT count(DISTINCT u.id),count(i.id) FROM users u JOIN auth_identities i ON i.user_id=u.id WHERE i.provider_subject=$1`, sub).Scan(&usersCount, &identityCount); err != nil {
		t.Fatal(err)
	}
	if usersCount != 1 || identityCount != 1 {
		t.Fatalf("users=%d identities=%d", usersCount, identityCount)
	}
	_, _ = pool.Exec(ctx, `DELETE FROM users WHERE id IN (SELECT user_id FROM auth_identities WHERE provider_subject=$1)`, sub)
}
