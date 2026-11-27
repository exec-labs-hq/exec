package clerkwebhooks

import (
	"context"
	"encoding/json"
	"fmt"
	"testing"

	"github.com/exec/api/internal/appactivity"
	"github.com/google/uuid"
)

func TestUserDeletedPurgesActivityAndBlocksLateRecord(t *testing.T) {
	processor, pool := testProcessor(t)
	repo := appactivity.NewRepository(pool)
	ctx := context.Background()
	userID := "user_w" + uniqueSuffix()
	createdMsg, deletedMsg := "msg_"+uniqueSuffix(), "msg_"+uniqueSuffix()
	cleanup(t, pool, []string{createdMsg, deletedMsg}, "", userID)

	userCreated := json.RawMessage(fmt.Sprintf(
		`{"id":%q,"email_addresses":[{"id":"idn_1","email_address":"%s@example.com","verification":{"status":"verified"}}],"primary_email_address_id":"idn_1"}`,
		userID, userID))
	if err := processor.Process(ctx, createdMsg, EventUserCreated, userCreated); err != nil {
		t.Fatal(err)
	}

	initial := appactivity.Activity{
		UserID:     userID,
		InstallID:  uuid.NewString(),
		AppVersion: "0.4.1",
		OS:         "macos",
		Features:   []string{"canvas", "terminal"},
	}
	if err := repo.Record(ctx, initial); err != nil {
		t.Fatal(err)
	}

	userDeleted := json.RawMessage(fmt.Sprintf(`{"id":%q,"deleted":true}`, userID))
	if err := processor.Process(ctx, deletedMsg, EventUserDeleted, userDeleted); err != nil {
		t.Fatal(err)
	}

	var softDeleted bool
	if err := pool.QueryRow(ctx, `SELECT deleted_at IS NOT NULL FROM users WHERE id=$1`, userID).Scan(&softDeleted); err != nil || !softDeleted {
		t.Fatalf("softDeleted=%v err=%v", softDeleted, err)
	}

	var activityRows, firstUseRows int
	if err := pool.QueryRow(ctx, `SELECT
		(SELECT count(*) FROM app_activity WHERE user_id=$1),
		(SELECT count(*) FROM app_feature_first_use WHERE user_id=$1)`, userID).Scan(&activityRows, &firstUseRows); err != nil {
		t.Fatal(err)
	}
	if activityRows != 0 || firstUseRows != 0 {
		t.Fatalf("after user.deleted: app_activity=%d app_feature_first_use=%d, want 0 and 0", activityRows, firstUseRows)
	}

	// A late metric flush carrying a still-unexpired JWT must be a no-op after soft-delete.
	late := appactivity.Activity{
		UserID:     userID,
		InstallID:  uuid.NewString(),
		AppVersion: "0.4.2",
		OS:         "macos",
		Features:   []string{"chat"},
	}
	if err := repo.Record(ctx, late); err != nil {
		t.Fatalf("late Record after soft-delete returned error: %v", err)
	}
	if err := pool.QueryRow(ctx, `SELECT
		(SELECT count(*) FROM app_activity WHERE user_id=$1),
		(SELECT count(*) FROM app_feature_first_use WHERE user_id=$1)`, userID).Scan(&activityRows, &firstUseRows); err != nil {
		t.Fatal(err)
	}
	if activityRows != 0 || firstUseRows != 0 {
		t.Fatalf("after late Record: app_activity=%d app_feature_first_use=%d, want 0 and 0", activityRows, firstUseRows)
	}
}

func TestOrganizationDeletedClearsActivityOrganizationID(t *testing.T) {
	processor, pool := testProcessor(t)
	repo := appactivity.NewRepository(pool)
	ctx := context.Background()
	organizationID := "org_w" + uniqueSuffix()
	userID := "user_w" + uniqueSuffix()
	orgCreatedMsg, orgDeletedMsg := "msg_"+uniqueSuffix(), "msg_"+uniqueSuffix()
	cleanup(t, pool, []string{orgCreatedMsg, orgDeletedMsg}, organizationID, userID)

	orgCreated := json.RawMessage(fmt.Sprintf(
		`{"id":%q,"name":"Acme","slug":"acme","created_by":%q,"created_at":1700000000000,"updated_at":1700000000000}`,
		organizationID, userID))
	if err := processor.Process(ctx, orgCreatedMsg, EventOrganizationCreated, orgCreated); err != nil {
		t.Fatal(err)
	}
	if err := repo.Record(ctx, appactivity.Activity{
		UserID:         userID,
		OrganizationID: organizationID,
		InstallID:      uuid.NewString(),
		AppVersion:     "0.4.1",
		OS:             "macos",
		Features:       []string{"home"},
	}); err != nil {
		t.Fatal(err)
	}

	orgDeleted := json.RawMessage(fmt.Sprintf(`{"id":%q,"deleted":true}`, organizationID))
	if err := processor.Process(ctx, orgDeletedMsg, EventOrganizationDeleted, orgDeleted); err != nil {
		t.Fatal(err)
	}

	var rows int
	var cleared bool
	if err := pool.QueryRow(ctx,
		`SELECT count(*) OVER (), organization_id IS NULL FROM app_activity WHERE user_id=$1`,
		userID).Scan(&rows, &cleared); err != nil {
		t.Fatal(err)
	}
	if rows != 1 || !cleared {
		t.Fatalf("rows=%d organization_id cleared=%v, want 1 and true", rows, cleared)
	}
}
