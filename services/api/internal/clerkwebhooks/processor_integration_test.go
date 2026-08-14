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

	"github.com/exec/api/internal/organizations"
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
	return NewProcessor(organizations.NewRepository(pool)), pool
}

func cleanup(t *testing.T, pool *pgxpool.Pool, svixIDs []string, organizationID, userID string) {
	t.Helper()
	t.Cleanup(func() {
		ctx := context.Background()
		for _, svixID := range svixIDs {
			_, _ = pool.Exec(ctx, `DELETE FROM clerk_webhook_deliveries WHERE svix_id=$1`, svixID)
		}
		if organizationID != "" {
			_, _ = pool.Exec(ctx, `DELETE FROM organizations WHERE id=$1`, organizationID)
		}
		if userID != "" {
			_, _ = pool.Exec(ctx, `DELETE FROM users WHERE id=$1`, userID)
		}
	})
}

func TestOrganizationLifecycleMirrorsAndReplaysExactlyOnce(t *testing.T) {
	processor, pool := testProcessor(t)
	ctx := context.Background()
	organizationID := "org_w" + uniqueSuffix()
	userID := "user_w" + uniqueSuffix()
	svixID := "msg_" + uniqueSuffix()
	cleanup(t, pool, []string{svixID}, organizationID, userID)

	created := json.RawMessage(fmt.Sprintf(
		`{"id":%q,"name":"Acme","slug":"acme","created_by":%q,"created_at":1700000000000,"updated_at":1700000000000}`,
		organizationID, userID))
	if err := processor.Process(ctx, svixID, EventOrganizationCreated, created); err != nil {
		t.Fatal(err)
	}

	// A redelivery of the same Svix ID must be a committed no-op, even when the
	// payload has changed in the meantime.
	renamed := json.RawMessage(fmt.Sprintf(
		`{"id":%q,"name":"Renamed","slug":"acme","created_by":%q,"created_at":1700000000000,"updated_at":1800000000000}`,
		organizationID, userID))
	if err := processor.Process(ctx, svixID, EventOrganizationCreated, renamed); err != nil {
		t.Fatal(err)
	}

	var name string
	if err := pool.QueryRow(ctx, `SELECT name FROM organizations WHERE id=$1`, organizationID).Scan(&name); err != nil {
		t.Fatal(err)
	}
	if name != "Acme" {
		t.Fatalf("replayed delivery mutated the mirror: name=%q", name)
	}
}

func TestStaleOrganizationUpdateCannotRegressANewerMirror(t *testing.T) {
	processor, pool := testProcessor(t)
	ctx := context.Background()
	organizationID := "org_w" + uniqueSuffix()
	userID := "user_w" + uniqueSuffix()
	newer, older := "msg_"+uniqueSuffix(), "msg_"+uniqueSuffix()
	cleanup(t, pool, []string{newer, older}, organizationID, userID)

	payload := func(name string, updatedAt int64) json.RawMessage {
		return json.RawMessage(fmt.Sprintf(
			`{"id":%q,"name":%q,"created_by":%q,"created_at":1700000000000,"updated_at":%d}`,
			organizationID, name, userID, updatedAt))
	}
	if err := processor.Process(ctx, newer, EventOrganizationUpdated, payload("Current", 1800000000000)); err != nil {
		t.Fatal(err)
	}
	// Out-of-order delivery carrying an older provider timestamp.
	if err := processor.Process(ctx, older, EventOrganizationUpdated, payload("Stale", 1700000000000)); err != nil {
		t.Fatal(err)
	}

	var name string
	if err := pool.QueryRow(ctx, `SELECT name FROM organizations WHERE id=$1`, organizationID).Scan(&name); err != nil {
		t.Fatal(err)
	}
	if name != "Current" {
		t.Fatalf("stale event regressed the mirror: name=%q", name)
	}
}

func TestMembershipEventRepairsAMissingOrganizationAndUserBeforeWriting(t *testing.T) {
	processor, pool := testProcessor(t)
	ctx := context.Background()
	organizationID := "org_w" + uniqueSuffix()
	userID := "user_w" + uniqueSuffix()
	svixID := "msg_" + uniqueSuffix()
	cleanup(t, pool, []string{svixID}, organizationID, userID)

	// Neither the organization nor the user webhook has arrived yet. A missing
	// foreign-key target must be repaired, not fail the delivery.
	membership := json.RawMessage(fmt.Sprintf(
		`{"id":"orgmem_%s","role":"org:admin","created_at":1700000000000,"updated_at":1700000000000,
		  "organization":{"id":%q,"name":"Acme","created_by":%q,"created_at":1700000000000,"updated_at":1700000000000},
		  "public_user_data":{"user_id":%q}}`, uniqueSuffix(), organizationID, userID, userID))
	if err := processor.Process(ctx, svixID, EventMembershipCreated, membership); err != nil {
		t.Fatal(err)
	}

	var role string
	if err := pool.QueryRow(ctx, `SELECT role FROM organization_memberships
		WHERE organization_id=$1 AND user_id=$2 AND deleted_at IS NULL`, organizationID, userID).Scan(&role); err != nil {
		t.Fatal(err)
	}
	if role != "org:admin" {
		t.Fatalf("role = %q", role)
	}
}

func TestMembershipDeletionEndsTheMembershipWithoutRemovingHistory(t *testing.T) {
	processor, pool := testProcessor(t)
	ctx := context.Background()
	organizationID := "org_w" + uniqueSuffix()
	userID := "user_w" + uniqueSuffix()
	membershipID := "orgmem_" + uniqueSuffix()
	createdID, deletedID := "msg_"+uniqueSuffix(), "msg_"+uniqueSuffix()
	cleanup(t, pool, []string{createdID, deletedID}, organizationID, userID)

	body := fmt.Sprintf(
		`{"id":%q,"role":"org:member","created_at":1700000000000,"updated_at":1700000000000,
		  "organization":{"id":%q,"name":"Acme","created_at":1700000000000,"updated_at":1700000000000},
		  "public_user_data":{"user_id":%q}}`, membershipID, organizationID, userID)
	if err := processor.Process(ctx, createdID, EventMembershipCreated, json.RawMessage(body)); err != nil {
		t.Fatal(err)
	}
	if err := processor.Process(ctx, deletedID, EventMembershipDeleted, json.RawMessage(body)); err != nil {
		t.Fatal(err)
	}

	var active bool
	if err := pool.QueryRow(ctx, `SELECT deleted_at IS NULL FROM organization_memberships
		WHERE organization_id=$1 AND user_id=$2`, organizationID, userID).Scan(&active); err != nil {
		t.Fatal(err)
	}
	if active {
		t.Fatal("membership must be ended after a deletion event")
	}
}

func TestInvitationLifecycleNeverRegressesATerminalStatus(t *testing.T) {
	processor, pool := testProcessor(t)
	ctx := context.Background()
	organizationID := "org_w" + uniqueSuffix()
	invitationID := "orginv_" + uniqueSuffix()
	email := "invitee+" + uniqueSuffix() + "@example.com"
	orgMsg, createdMsg, acceptedMsg, lateMsg := "msg_"+uniqueSuffix(), "msg_"+uniqueSuffix(), "msg_"+uniqueSuffix(), "msg_"+uniqueSuffix()
	cleanup(t, pool, []string{orgMsg, createdMsg, acceptedMsg, lateMsg}, organizationID, "")

	if err := processor.Process(ctx, orgMsg, EventOrganizationCreated, json.RawMessage(fmt.Sprintf(
		`{"id":%q,"name":"Acme","created_at":1700000000000,"updated_at":1700000000000}`, organizationID))); err != nil {
		t.Fatal(err)
	}
	invitation := func(status string) json.RawMessage {
		return json.RawMessage(fmt.Sprintf(
			`{"id":%q,"email_address":%q,"role":"org:member","status":%q,"organization_id":%q}`,
			invitationID, email, status, organizationID))
	}
	if err := processor.Process(ctx, createdMsg, EventInvitationCreated, invitation("pending")); err != nil {
		t.Fatal(err)
	}
	if err := processor.Process(ctx, acceptedMsg, EventInvitationAccepted, invitation("accepted")); err != nil {
		t.Fatal(err)
	}
	// A late duplicate of the creation event must not resurrect the invitation.
	if err := processor.Process(ctx, lateMsg, EventInvitationCreated, invitation("pending")); err != nil {
		t.Fatal(err)
	}

	var status string
	if err := pool.QueryRow(ctx, `SELECT status FROM organization_invitations WHERE id=$1`, invitationID).Scan(&status); err != nil {
		t.Fatal(err)
	}
	if status != "accepted" {
		t.Fatalf("status = %q, want accepted", status)
	}
}

func TestUnknownEventsAreNotRecordedSoTheyCanBeHandledLater(t *testing.T) {
	processor, pool := testProcessor(t)
	ctx := context.Background()
	svixID := "msg_" + uniqueSuffix()
	cleanup(t, pool, []string{svixID}, "", "")

	if err := processor.Process(ctx, svixID, "session.created", json.RawMessage(`{"id":"sess_1"}`)); err != nil {
		t.Fatal(err)
	}
	var recorded bool
	if err := pool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM clerk_webhook_deliveries WHERE svix_id=$1)`, svixID).Scan(&recorded); err != nil {
		t.Fatal(err)
	}
	if recorded {
		t.Fatal("an unhandled event must not be recorded as processed")
	}
}

func TestAFailedDispatchRollsBackItsDeliveryClaimSoRedeliveryStillApplies(t *testing.T) {
	processor, pool := testProcessor(t)
	ctx := context.Background()
	svixID := "msg_" + uniqueSuffix()
	organizationID := "org_w" + uniqueSuffix()
	cleanup(t, pool, []string{svixID}, organizationID, "")

	// An organization payload with an unusable name fails validation inside the
	// transaction that already claimed the delivery ID.
	invalid := json.RawMessage(fmt.Sprintf(`{"id":%q,"name":"   ","created_at":1,"updated_at":1}`, organizationID))
	if err := processor.Process(ctx, svixID, EventOrganizationCreated, invalid); !errors.Is(err, ErrInvalidPayload) {
		t.Fatalf("err = %v, want invalid payload", err)
	}
	var recorded bool
	if err := pool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM clerk_webhook_deliveries WHERE svix_id=$1)`, svixID).Scan(&recorded); err != nil {
		t.Fatal(err)
	}
	if recorded {
		t.Fatal("a failed dispatch must not leave its delivery claim committed")
	}

	// The corrected redelivery must then apply normally.
	valid := json.RawMessage(fmt.Sprintf(`{"id":%q,"name":"Acme","created_at":1,"updated_at":1}`, organizationID))
	if err := processor.Process(ctx, svixID, EventOrganizationCreated, valid); err != nil {
		t.Fatal(err)
	}
	var name string
	if err := pool.QueryRow(ctx, `SELECT name FROM organizations WHERE id=$1`, organizationID).Scan(&name); err != nil {
		t.Fatal(err)
	}
	if name != "Acme" {
		t.Fatalf("name = %q", name)
	}
}

func TestOrganizationEventCompletesAReconcilingCreateByItsOperationStamp(t *testing.T) {
	processor, pool := testProcessor(t)
	ctx := context.Background()
	organizationID := "org_w" + uniqueSuffix()
	userID := "user_w" + uniqueSuffix()
	svixID := "msg_" + uniqueSuffix()
	cleanup(t, pool, []string{svixID}, organizationID, userID)

	if _, err := pool.Exec(ctx, `INSERT INTO users(id) VALUES($1)`, userID); err != nil {
		t.Fatal(err)
	}
	// An uncertain create has no provider resource identifier yet: the response
	// carrying it was lost. Only Exec's own operation stamp can link the two.
	operationID := ""
	if err := pool.QueryRow(ctx, `INSERT INTO organization_mutations
		(id,idempotency_key,actor_user_id,kind,request_hash,status,expires_at)
		VALUES(gen_random_uuid(),$1,$2,'organization.create',repeat('a',64),'reconciling',now()+interval '1 day')
		RETURNING id::text`, "key-"+uniqueSuffix(), userID).Scan(&operationID); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `DELETE FROM organization_mutations WHERE id=$1::uuid`, operationID)
	})

	if err := processor.Process(ctx, svixID, EventOrganizationCreated, json.RawMessage(fmt.Sprintf(
		`{"id":%q,"name":"Acme","created_by":%q,"created_at":1,"updated_at":1,
		  "private_metadata":{"exec_operation_id":%q}}`, organizationID, userID, operationID))); err != nil {
		t.Fatal(err)
	}

	var status, resource string
	if err := pool.QueryRow(ctx, `SELECT status,COALESCE(provider_resource_id,'')
		FROM organization_mutations WHERE id=$1::uuid`, operationID).Scan(&status, &resource); err != nil {
		t.Fatal(err)
	}
	if status != "succeeded" || resource != organizationID {
		t.Fatalf("operation status=%q resource=%q", status, resource)
	}
}

func TestOrganizationEventCompletesAReconcilingOperation(t *testing.T) {
	processor, pool := testProcessor(t)
	ctx := context.Background()
	organizationID := "org_w" + uniqueSuffix()
	userID := "user_w" + uniqueSuffix()
	svixID := "msg_" + uniqueSuffix()
	cleanup(t, pool, []string{svixID}, organizationID, userID)

	if _, err := pool.Exec(ctx, `INSERT INTO users(id) VALUES($1)`, userID); err != nil {
		t.Fatal(err)
	}
	operationID := ""
	if err := pool.QueryRow(ctx, `INSERT INTO organization_mutations
		(id,idempotency_key,actor_user_id,kind,request_hash,status,provider_resource_id,expires_at)
		VALUES(gen_random_uuid(),$1,$2,'organization.create',repeat('a',64),'reconciling',$3,now()+interval '1 day')
		RETURNING id::text`, "key-"+uniqueSuffix(), userID, organizationID).Scan(&operationID); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `DELETE FROM organization_mutations WHERE id=$1::uuid`, operationID)
	})

	if err := processor.Process(ctx, svixID, EventOrganizationCreated, json.RawMessage(fmt.Sprintf(
		`{"id":%q,"name":"Acme","created_by":%q,"created_at":1,"updated_at":1}`, organizationID, userID))); err != nil {
		t.Fatal(err)
	}

	var status string
	if err := pool.QueryRow(ctx, `SELECT status FROM organization_mutations WHERE id=$1::uuid`, operationID).Scan(&status); err != nil {
		t.Fatal(err)
	}
	if status != "succeeded" {
		t.Fatalf("operation status = %q, want succeeded", status)
	}
}
