package clerkwebhooks

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strconv"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

var sequence atomic.Int64

func uniqueSuffix() string {
	return strconv.FormatInt(time.Now().UnixNano(), 36) + strconv.FormatInt(sequence.Add(1), 36)
}

func testProcessor(t *testing.T) (*Processor, *pgxpool.Pool) {
	t.Helper()
	databaseURL := os.Getenv("EXEC_TEST_DATABASE_URL")
	if databaseURL == "" {
		t.Skip("EXEC_TEST_DATABASE_URL is not set")
	}
	pool, err := pgxpool.New(context.Background(), databaseURL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	return NewProcessor(NewPoolStore(pool)), pool
}

func cleanup(t *testing.T, pool *pgxpool.Pool, svixIDs []string, userID string) {
	t.Helper()
	t.Cleanup(func() {
		ctx := context.Background()
		for _, svixID := range svixIDs {
			_, _ = pool.Exec(ctx, `DELETE FROM clerk_webhook_deliveries WHERE svix_id=$1`, svixID)
		}
		if userID != "" {
			_, _ = pool.Exec(ctx, `DELETE FROM users WHERE id=$1`, userID)
		}
	})
}

func deliveryRecorded(t *testing.T, pool *pgxpool.Pool, svixID string) bool {
	t.Helper()
	var recorded bool
	if err := pool.QueryRow(context.Background(),
		`SELECT EXISTS(SELECT 1 FROM clerk_webhook_deliveries WHERE svix_id=$1)`, svixID).Scan(&recorded); err != nil {
		t.Fatal(err)
	}
	return recorded
}

func TestUserEventMirrorsAndReplaysExactlyOnce(t *testing.T) {
	processor, pool := testProcessor(t)
	ctx := context.Background()
	userID := "user_w" + uniqueSuffix()
	svixID := "msg_" + uniqueSuffix()
	cleanup(t, pool, []string{svixID}, userID)

	payload := func(first string) json.RawMessage {
		return json.RawMessage(fmt.Sprintf(
			`{"id":%q,"first_name":%q,"last_name":"Lovelace","email_addresses":[{"id":"idn_1","email_address":"%s@example.com","verification":{"status":"verified"}}],"primary_email_address_id":"idn_1"}`,
			userID, first, userID))
	}
	if err := processor.Process(ctx, svixID, EventUserCreated, payload("Ada")); err != nil {
		t.Fatal(err)
	}
	// The same delivery ID with different content is a replay and must be a no-op.
	if err := processor.Process(ctx, svixID, EventUserCreated, payload("Changed")); err != nil {
		t.Fatal(err)
	}
	var given string
	if err := pool.QueryRow(ctx, `SELECT given_name FROM users WHERE id=$1`, userID).Scan(&given); err != nil {
		t.Fatal(err)
	}
	if given != "Ada" {
		t.Fatalf("given_name = %q, a replayed delivery must not apply twice", given)
	}
}

func TestUnknownEventsAreNotRecordedSoTheyCanBeHandledLater(t *testing.T) {
	processor, pool := testProcessor(t)
	ctx := context.Background()
	svixID := "msg_" + uniqueSuffix()
	cleanup(t, pool, []string{svixID}, "")

	if err := processor.Process(ctx, svixID, "session.created", json.RawMessage(`{"id":"sess_1"}`)); err != nil {
		t.Fatal(err)
	}
	if deliveryRecorded(t, pool, svixID) {
		t.Fatal("an unhandled event must not be recorded as processed")
	}
}

func TestOrganizationEventsAreIgnoredBecauseExecHasNoOrganizations(t *testing.T) {
	processor, pool := testProcessor(t)
	ctx := context.Background()
	for _, eventType := range []string{
		"organization.created", "organizationMembership.created", "organizationInvitation.created",
		"organization_membership.created",
	} {
		svixID := "msg_" + uniqueSuffix()
		cleanup(t, pool, []string{svixID}, "")
		if err := processor.Process(ctx, svixID, eventType, json.RawMessage(`{"id":"org_1"}`)); err != nil {
			t.Fatalf("%s: %v", eventType, err)
		}
		if deliveryRecorded(t, pool, svixID) {
			t.Fatalf("%s must not be processed", eventType)
		}
	}
}

func TestAFailedDispatchRollsBackItsDeliveryClaimSoRedeliveryStillApplies(t *testing.T) {
	processor, pool := testProcessor(t)
	ctx := context.Background()
	svixID := "msg_" + uniqueSuffix()
	userID := "user_w" + uniqueSuffix()
	cleanup(t, pool, []string{svixID}, userID)

	// A payload without an id fails validation inside the transaction that
	// already claimed the delivery ID.
	if err := processor.Process(ctx, svixID, EventUserCreated, json.RawMessage(`{"first_name":"Ada"}`)); !errors.Is(err, ErrInvalidPayload) {
		t.Fatalf("err = %v, want invalid payload", err)
	}
	if deliveryRecorded(t, pool, svixID) {
		t.Fatal("a failed dispatch must not leave its delivery claim committed")
	}

	// The corrected redelivery must then apply normally.
	valid := json.RawMessage(fmt.Sprintf(`{"id":%q,"first_name":"Ada"}`, userID))
	if err := processor.Process(ctx, svixID, EventUserCreated, valid); err != nil {
		t.Fatal(err)
	}
	var given string
	if err := pool.QueryRow(ctx, `SELECT given_name FROM users WHERE id=$1`, userID).Scan(&given); err != nil {
		t.Fatal(err)
	}
	if given != "Ada" {
		t.Fatalf("given_name = %q", given)
	}
}
