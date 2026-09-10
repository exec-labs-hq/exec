package loops

import (
	"context"
	"errors"
	"os"
	"strconv"
	"sync/atomic"
	"testing"
	"time"

	"github.com/exec/api/internal/cloudrepos"
	"github.com/jackc/pgx/v5/pgxpool"
)

// These tests cover the three properties that only a real database and the real
// service can demonstrate: that a projection is monotonic rather than
// order-dependent, that a client-reserved identifier cannot be used to reach
// another tenant's record, and that a Loop on somebody's private Project is not
// visible to their organization. Everything else about this package is
// deterministic and tested without a database.
//
// They skip when the test database is not configured, but never in CI: a
// security boundary that silently skips is a security boundary nobody checked.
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

func goalProjection(id string, version int64, remote string) LoopProjection {
	return LoopProjection{
		ID:            id,
		Project:       cloudrepos.Identity{CanonicalRemote: remote, Origin: cloudrepos.OriginRemote, DisplayName: "Acme"},
		Name:          "Reduce flaky tests",
		Objective:     "Find and fix the flakiest test in the suite.",
		Type:          TypeGoal,
		State:         StateEnabled,
		MaxRunSeconds: 2 * 60 * 60,
		Version:       version,
	}
}

// A device retries. Its retries arrive late, out of order, and after the state
// they describe has already moved on. Newer state must win and older state must
// be accepted quietly, because the alternative is an outbox row that can never
// drain and a Run whose team visibility is stuck forever.
func TestLoopProjectionIsMonotonic(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	service := NewService(NewRepository(pool))
	org, owner := seedOrganization(t, pool), seedUser(t, pool)
	loopID := "loop_t" + uniqueSuffix()
	remote := "https://github.com/acme/" + uniqueSuffix()

	if _, err := service.PutLoop(ctx, org, owner, goalProjection(loopID, 1, remote)); err != nil {
		t.Fatalf("first projection: %v", err)
	}

	newer := goalProjection(loopID, 4, remote)
	newer.State = StatePaused
	if _, err := service.PutLoop(ctx, org, owner, newer); err != nil {
		t.Fatalf("newer projection: %v", err)
	}

	// A version gap is not an error. A device whose intermediate update was lost
	// still publishes complete state, so there is nothing to reconstruct.
	stale := goalProjection(loopID, 2, remote)
	stale.State = StateEnabled
	applied, err := service.PutLoop(ctx, org, owner, stale)
	if err != nil {
		t.Fatalf("stale projection was rejected instead of acknowledged: %v", err)
	}
	if applied.State != StatePaused || applied.Version != 4 {
		t.Fatalf("stale projection overwrote newer state: %+v", applied)
	}

	// A repeat of the current version is the ordinary shape of a lost response.
	if _, err := service.PutLoop(ctx, org, owner, newer); err != nil {
		t.Fatalf("repeated projection: %v", err)
	}
}

// A client-reserved identifier is chosen by a device this service does not
// control. Handing back the existing record for a colliding id would disclose
// another organization's Loop to whoever guessed it, and adopting it would be
// worse.
func TestLoopIdentifierCannotReachAnotherTenant(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	service := NewService(NewRepository(pool))
	firstOrg, firstOwner := seedOrganization(t, pool), seedUser(t, pool)
	secondOrg, secondOwner := seedOrganization(t, pool), seedUser(t, pool)
	loopID := "loop_t" + uniqueSuffix()

	if _, err := service.PutLoop(ctx, firstOrg, firstOwner,
		goalProjection(loopID, 1, "https://github.com/acme/"+uniqueSuffix())); err != nil {
		t.Fatal(err)
	}

	intruder := goalProjection(loopID, 99, "https://github.com/other/"+uniqueSuffix())
	intruder.Name, intruder.Objective = "Stolen", "Stolen"
	for _, actor := range []struct {
		name string
		org  string
		user string
	}{
		{"another organization", secondOrg, secondOwner},
		{"another member of the same organization", firstOrg, secondOwner},
	} {
		t.Run(actor.name, func(t *testing.T) {
			loop, err := service.PutLoop(ctx, actor.org, actor.user, intruder)
			if !errors.Is(err, ErrIDTaken) {
				t.Fatalf("got (%+v, %v), want ErrIDTaken", loop, err)
			}
			if loop != nil {
				t.Fatal("the existing record was disclosed to a caller who does not own it")
			}
		})
	}

	// The original is untouched.
	original, err := service.GetLoop(ctx, firstOrg, firstOwner, loopID)
	if err != nil {
		t.Fatal(err)
	}
	if original.Name != "Reduce flaky tests" || original.Version != 1 {
		t.Fatalf("original Loop was modified: %+v", original)
	}
}

// A local-only Project exists on one Mac and is shared with nobody. Its Loops
// and their history are as private as the folder they run in.
func TestLocalOnlyProjectLoopsAreOwnerVisibleOnly(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	service := NewService(NewRepository(pool))
	org, owner, teammate := seedOrganization(t, pool), seedUser(t, pool), seedUser(t, pool)
	loopID := "loop_t" + uniqueSuffix()

	private := goalProjection(loopID, 1, "")
	private.Project = cloudrepos.Identity{Origin: cloudrepos.OriginLocal, DisplayName: "Scratch"}
	if _, err := service.PutLoop(ctx, org, owner, private); err != nil {
		t.Fatal(err)
	}

	if _, err := service.GetLoop(ctx, org, owner, loopID); err != nil {
		t.Fatalf("owner cannot read their own Loop: %v", err)
	}
	if _, err := service.GetLoop(ctx, org, teammate, loopID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("teammate read a private Loop: %v", err)
	}
	if _, _, err := service.ListRuns(ctx, org, teammate, loopID, "", 0); !errors.Is(err, ErrNotFound) {
		t.Fatalf("teammate read a private Loop's history: %v", err)
	}
	visible, _, err := service.ListLoops(ctx, org, teammate, ListFilter{})
	if err != nil {
		t.Fatal(err)
	}
	for _, loop := range visible {
		if loop.ID == loopID {
			t.Fatal("a private Loop appeared in a teammate's index")
		}
	}
}

// Run summaries follow the same monotonic rule as definitions, and a Run may
// only be written by the Mac that owns its Loop.
func TestRunProjectionMonotonicAndOwnerOnly(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	service := NewService(NewRepository(pool))
	org, owner, teammate := seedOrganization(t, pool), seedUser(t, pool), seedUser(t, pool)
	loopID, runID := "loop_t"+uniqueSuffix(), "run_t"+uniqueSuffix()
	if _, err := service.PutLoop(ctx, org, owner,
		goalProjection(loopID, 1, "https://github.com/acme/"+uniqueSuffix())); err != nil {
		t.Fatal(err)
	}

	queued := RunProjection{
		ID: runID, LoopID: loopID, DefinitionVersion: 1, Version: 1,
		TriggerKind: TriggerGoalInitial, Status: RunQueued,
	}
	if _, err := service.PutRun(ctx, org, owner, loopID, queued); err != nil {
		t.Fatalf("first Run projection: %v", err)
	}

	started := time.Now().UTC().Truncate(time.Millisecond)
	ready := queued
	ready.Version, ready.Status, ready.StartedAt = 2, RunReady, &started
	if _, err := service.PutRun(ctx, org, owner, loopID, ready); err != nil {
		t.Fatalf("second Run projection: %v", err)
	}

	replayed, err := service.PutRun(ctx, org, owner, loopID, queued)
	if err != nil {
		t.Fatalf("replayed Run projection was rejected: %v", err)
	}
	if replayed.Status != RunReady || replayed.Version != 2 {
		t.Fatalf("a replay moved the Run backwards: %+v", replayed)
	}

	if _, err := service.PutRun(ctx, org, teammate, loopID, ready); !errors.Is(err, ErrNotFound) {
		t.Fatalf("a teammate published somebody else's Run: %v", err)
	}

	// A Run cannot claim a definition version this service has never seen; the
	// history would contradict the definition rendered beside it.
	ahead := ready
	ahead.Version, ahead.DefinitionVersion = 3, 7
	if _, err := service.PutRun(ctx, org, owner, loopID, ahead); !errors.Is(err, ErrValidation) {
		t.Fatalf("a Run from an unpublished definition was accepted: %v", err)
	}
}
