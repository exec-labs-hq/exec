package plans

import (
	"context"
	"errors"
	"testing"
)

func TestPriorityIsOwnerOnlyVersionedAndIdempotent(t *testing.T) {
	pool := testPool(t)
	owner := seedUser(t, pool)
	other := seedUser(t, pool)
	org := seedOrganization(t, pool)
	svc := newTestService(t, pool, owner, other)
	seeded := seedConfirmedPlan(t, svc, org, owner)
	ctx := context.Background()

	initial, err := svc.GetPlan(ctx, org, seeded.planID)
	if err != nil {
		t.Fatal(err)
	}
	if initial.Plan.Priority != PriorityNone {
		t.Fatalf("default priority = %q, want none", initial.Plan.Priority)
	}

	key := "priority-" + uniqueSuffix()
	if err := svc.SetPriority(ctx, org, owner, seeded.planID, PriorityHigh, initial.Plan.Version, key); err != nil {
		t.Fatal(err)
	}
	after, err := svc.GetPlan(ctx, org, seeded.planID)
	if err != nil {
		t.Fatal(err)
	}
	if after.Plan.Priority != PriorityHigh || after.Plan.Version != initial.Plan.Version+1 {
		t.Fatalf("priority update = (%q, v%d), want (high, v%d)", after.Plan.Priority, after.Plan.Version, initial.Plan.Version+1)
	}

	// A transport retry with the same idempotency key cannot increment version again.
	if err := svc.SetPriority(ctx, org, owner, seeded.planID, PriorityHigh, initial.Plan.Version, key); err != nil {
		t.Fatal(err)
	}
	replayed, err := svc.GetPlan(ctx, org, seeded.planID)
	if err != nil {
		t.Fatal(err)
	}
	if replayed.Plan.Version != after.Plan.Version {
		t.Fatalf("replayed priority update advanced version to %d, want %d", replayed.Plan.Version, after.Plan.Version)
	}

	if err := svc.SetPriority(ctx, org, other, seeded.planID, PriorityUrgent, replayed.Plan.Version, "other-"+uniqueSuffix()); !errors.Is(err, ErrForbidden) {
		t.Fatalf("non-owner priority update error = %v, want forbidden", err)
	}
	if err := svc.SetPriority(ctx, org, owner, seeded.planID, Priority("critical"), replayed.Plan.Version, "invalid-"+uniqueSuffix()); !errors.Is(err, ErrValidation) {
		t.Fatalf("invalid priority update error = %v, want validation", err)
	}
	if err := svc.SetPriority(ctx, org, owner, seeded.planID, PriorityLow, initial.Plan.Version, "stale-"+uniqueSuffix()); !errors.Is(err, ErrVersionConflict) {
		t.Fatalf("stale priority update error = %v, want version conflict", err)
	}
}
