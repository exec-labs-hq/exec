package runners_test

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"sync"
	"testing"
	"time"

	"github.com/exec/api/internal/runners"
	"github.com/jackc/pgx/v5/pgxpool"
)

func TestRunnerChallengeAdmissionPrunesAndBoundsActiveRows(t *testing.T) {
	url := os.Getenv("EXEC_TEST_DATABASE_URL")
	if url == "" {
		if os.Getenv("CI") != "" {
			t.Fatal("EXEC_TEST_DATABASE_URL is required in CI")
		}
		t.Skip("EXEC_TEST_DATABASE_URL is not set")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	pool, err := pgxpool.New(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()

	const owner = "user_runnerChallengeCapacity"
	if _, err := pool.Exec(ctx, `INSERT INTO users(id,email,email_verified) VALUES($1,'runner-capacity@example.test',true)`, owner); err != nil {
		t.Fatal(err)
	}
	defer func() {
		cleanup, stop := context.WithTimeout(context.Background(), 5*time.Second)
		defer stop()
		if _, err := pool.Exec(cleanup, `DELETE FROM users WHERE id=$1`, owner); err != nil {
			t.Error(err)
		}
	}()

	seedEnrollment := func(index int) {
		t.Helper()
		if _, err := pool.Exec(ctx, `
			INSERT INTO runner_enrollments(id,user_id,host_id,runner_instance_id,public_key_ed25519,
				key_fingerprint,bootstrap_challenge_sha256,claim_expires_at)
			VALUES($1,$2,'host_challenge_fixture',$3,$4,'key_fixture','challenge_fixture',NOW()+INTERVAL '1 minute')`,
			fmt.Sprintf("enr_challenge_capacity_%d", index), owner, fmt.Sprintf("runner_%d", index),
			bytes.Repeat([]byte{42}, 32)); err != nil {
			t.Fatal(err)
		}
	}
	for i := 0; i < 9; i++ {
		seedEnrollment(i)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO runner_challenges(id,enrollment_id,purpose,nonce,expires_at,consumed_at)
		VALUES ('rch_capacity_expired','enr_challenge_capacity_0','renew','old',NOW()-INTERVAL '1 minute',NULL),
		       ('rch_capacity_consumed','enr_challenge_capacity_0','renew','old',NOW()+INTERVAL '1 minute',NOW())`); err != nil {
		t.Fatal(err)
	}

	repo := runners.NewRepository(pool)
	add := func(enrollment, index int) error {
		now := time.Now().UTC()
		return repo.CreateChallenge(ctx, runners.ChallengeRecord{
			ID: fmt.Sprintf("rch_capacity_%d_%d", enrollment, index), EnrollmentID: fmt.Sprintf("enr_challenge_capacity_%d", enrollment),
			Purpose: runners.PurposeRenew, Nonce: "fixture", CreatedAt: now, ExpiresAt: now.Add(time.Minute),
		}, fmt.Sprintf("runner_%d", enrollment))
	}
	var attempts sync.WaitGroup
	results := make(chan error, 16)
	for i := 0; i < cap(results); i++ {
		attempts.Add(1)
		go func(index int) {
			defer attempts.Done()
			results <- add(0, index)
		}(i)
	}
	attempts.Wait()
	close(results)
	admitted := 0
	for err := range results {
		switch {
		case err == nil:
			admitted++
		case errors.Is(err, runners.ErrConflict):
		default:
			t.Fatalf("challenge admission: %v", err)
		}
	}
	if admitted != 8 {
		t.Fatalf("concurrent admissions = %d, want 8", admitted)
	}
	var stale int
	if err := pool.QueryRow(ctx, `SELECT COUNT(*) FROM runner_challenges WHERE id IN ('rch_capacity_expired','rch_capacity_consumed')`).Scan(&stale); err != nil || stale != 0 {
		t.Fatalf("stale rows = %d, error = %v", stale, err)
	}
	for enrollment := 1; enrollment < 8; enrollment++ {
		for i := 0; i < 8; i++ {
			if err := add(enrollment, i); err != nil {
				t.Fatal(err)
			}
		}
	}
	if err := add(8, 0); !errors.Is(err, runners.ErrConflict) {
		t.Fatalf("admission over the owner's cap = %v, want ErrConflict", err)
	}
}
