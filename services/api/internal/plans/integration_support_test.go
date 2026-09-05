package plans

import (
	"context"
	"os"
	"strconv"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

// testPool opens the local development database used by every integration test
// in this package. Tests skip cleanly when it is not configured, matching the
// convention used by the organizations, users, and usage packages.
//
// They do not skip in CI. Everything this package asserts - thread depth,
// resolution, authorization, idempotency - is enforced by the database, so a
// silent skip would report a green build for a suite that checked nothing.
func testPool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	databaseURL := os.Getenv("EXEC_TEST_DATABASE_URL")
	if databaseURL == "" {
		if os.Getenv("CI") != "" {
			t.Fatal("EXEC_TEST_DATABASE_URL is required in CI: these tests are the database's contract")
		}
		t.Skip("EXEC_TEST_DATABASE_URL is not set")
	}
	pool, err := pgxpool.New(context.Background(), databaseURL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	return pool
}

var sequence atomic.Int64

func uniqueSuffix() string {
	return strconv.FormatInt(time.Now().UnixNano(), 36) + strconv.FormatInt(sequence.Add(1), 36)
}

// membershipStub answers IsMember from an explicit allow-set so reviewer
// validation is deterministic and never touches the organizations package.
type membershipStub struct{ members map[string]bool }

func (m membershipStub) IsMember(_ context.Context, _, userID string) (bool, error) {
	return m.members[userID], nil
}

// seedUser inserts a mirrored user and removes it, and everything that cascades
// from it, when the test finishes.
func seedUser(t *testing.T, pool *pgxpool.Pool) string {
	t.Helper()
	userID := "user_t" + uniqueSuffix()
	if _, err := pool.Exec(context.Background(),
		`INSERT INTO users(id,email,email_verified,display_name,given_name)
		 VALUES($1,$2,true,'Test Person','Test')`, userID, userID+"@acme.test"); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `DELETE FROM users WHERE id=$1`, userID)
	})
	return userID
}

// seedOrganization inserts an organization and removes it, cascading its plans
// and cloud repositories, when the test finishes.
func seedOrganization(t *testing.T, pool *pgxpool.Pool) string {
	t.Helper()
	orgID := "org_t" + uniqueSuffix()
	if _, err := pool.Exec(context.Background(),
		`INSERT INTO organizations(id,name) VALUES($1,'Acme Inc')`, orgID); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `DELETE FROM organizations WHERE id=$1`, orgID)
	})
	return orgID
}

// seededPlan is a plan with one confirmed revision, ready for review ingest.
type seededPlan struct {
	planID     string
	revisionID string
	digest     string
}

// seedConfirmedPlan creates an owned plan and confirms one revision so it has a
// confirmed_plan_revision_id, the precondition every review path requires.
func seedConfirmedPlan(t *testing.T, svc *Service, orgID, ownerID string) seededPlan {
	t.Helper()
	ctx := context.Background()
	planID := "plan_t" + uniqueSuffix()
	slug := "plan-" + uniqueSuffix()
	if _, err := svc.CreatePlan(ctx, orgID, ownerID, CreatePlanInput{
		ID: planID, RepositoryName: "Acme", RepositoryOrigin: "local", Title: "Test plan", Slug: slug,
	}); err != nil {
		t.Fatal(err)
	}
	revisionID := "rev_t" + uniqueSuffix()
	body := "# Plan\n"
	if err := svc.Confirm(ctx, orgID, ownerID, planID, ConfirmInput{
		BaseBranch: "main", BaseCommit: "abc123", PlannedAgainstCommit: "abc123",
		PlanRevisionID:  revisionID,
		AggregateDigest: "digest-" + revisionID,
		TreeHash:        "tree-" + revisionID,
		Members: []ConfirmMember{{
			LogicalPath: "plan.md", Kind: "plan", Body: body, Digest: "d-" + revisionID,
		}},
	}); err != nil {
		t.Fatal(err)
	}
	return seededPlan{planID: planID, revisionID: revisionID, digest: "digest-" + revisionID}
}

// seedReviewBatch inserts one batch directly, for tests that need to hand-write
// run rows in states the service will not produce on demand (an abandoned run,
// for instance). Tests that exercise admission itself must go through the
// service, not this helper.
func seedReviewBatch(t *testing.T, pool *pgxpool.Pool, orgID, ownerID string, p seededPlan) string {
	t.Helper()
	batchID := "batch_t" + uniqueSuffix()
	if _, err := pool.Exec(context.Background(),
		`INSERT INTO plan_review_batches
		 (id,organization_id,plan_id,plan_revision_id,plan_digest,created_by_user_id)
		 VALUES($1,$2,$3,$4,$5,$6)`,
		batchID, orgID, p.planID, p.revisionID, p.digest, ownerID); err != nil {
		t.Fatal(err)
	}
	return batchID
}

func newTestService(t *testing.T, pool *pgxpool.Pool, members ...string) *Service {
	t.Helper()
	allow := make(map[string]bool, len(members))
	for _, id := range members {
		allow[id] = true
	}
	return NewService(NewRepository(pool), membershipStub{members: allow})
}

func countRows(t *testing.T, pool *pgxpool.Pool, query string, args ...any) int {
	t.Helper()
	var n int
	if err := pool.QueryRow(context.Background(), query, args...).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}
