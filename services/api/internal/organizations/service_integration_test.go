package organizations

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/exec/api/internal/clerkorg"
)

func TestCreateOrganizationMirrorsProviderStateAndMakesTheCreatorAdmin(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	actor := seedUser(t, pool, "person+"+uniqueSuffix()+"@acme.test")
	gateway := &fakeGateway{}
	service := newTestService(t, pool, gateway)

	result, err := service.CreateOrganization(ctx, actor, "  Acme   Inc  ", key("create"))
	if err != nil {
		t.Fatal(err)
	}
	cleanupOrganization(t, pool, gateway.createdID)

	if result.Status != MutationSucceeded || result.Organization == nil {
		t.Fatalf("result = %#v", result)
	}
	if result.Organization.Name != "Acme Inc" {
		t.Fatalf("name = %q, want normalized", result.Organization.Name)
	}
	if result.Organization.Role != RoleAdmin {
		t.Fatalf("creator role = %q", result.Organization.Role)
	}
	var audits int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM organization_audit_events
		WHERE organization_id=$1 AND action=$2`, gateway.createdID, AuditOrganizationCreated).Scan(&audits); err != nil {
		t.Fatal(err)
	}
	if audits != 1 {
		t.Fatalf("audit events = %d, want 1", audits)
	}
}

func TestCreateOrganizationReplaysOneOperationInsteadOfCallingTheProviderTwice(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	actor := seedUser(t, pool, "person+"+uniqueSuffix()+"@acme.test")
	gateway := &fakeGateway{}
	service := newTestService(t, pool, gateway)
	idempotencyKey := key("create")

	first, err := service.CreateOrganization(ctx, actor, "Acme", idempotencyKey)
	if err != nil {
		t.Fatal(err)
	}
	cleanupOrganization(t, pool, gateway.createdID)
	second, err := service.CreateOrganization(ctx, actor, "Acme", idempotencyKey)
	if err != nil {
		t.Fatal(err)
	}

	if gateway.createCalls != 1 {
		t.Fatalf("provider create calls = %d, want exactly 1", gateway.createCalls)
	}
	if second.OperationID != first.OperationID {
		t.Fatalf("operation ids diverged: %q then %q", first.OperationID, second.OperationID)
	}
	if second.Organization == nil || second.Organization.ID != first.Organization.ID {
		t.Fatalf("replay returned %#v", second.Organization)
	}
}

func TestReusingAnIdempotencyKeyWithDifferentInputIsAConflict(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	actor := seedUser(t, pool, "person+"+uniqueSuffix()+"@acme.test")
	gateway := &fakeGateway{}
	service := newTestService(t, pool, gateway)
	idempotencyKey := key("create")

	if _, err := service.CreateOrganization(ctx, actor, "Acme", idempotencyKey); err != nil {
		t.Fatal(err)
	}
	cleanupOrganization(t, pool, gateway.createdID)

	_, err := service.CreateOrganization(ctx, actor, "Different Name", idempotencyKey)
	if !errors.Is(err, ErrMutationConflict) {
		t.Fatalf("err = %v, want conflict", err)
	}
	if gateway.createCalls != 1 {
		t.Fatalf("provider create calls = %d, want exactly 1", gateway.createCalls)
	}
}

func TestUncertainProviderOutcomeReconcilesInsteadOfCreatingADuplicate(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	actor := seedUser(t, pool, "person+"+uniqueSuffix()+"@acme.test")
	gateway := &fakeGateway{createErr: &clerkorg.Error{Outcome: clerkorg.OutcomeUncertain, Code: clerkorg.CodeUnavailable}}
	service := newTestService(t, pool, gateway)
	idempotencyKey := key("create")

	// An unknown outcome is not reported as a failure the client could retry.
	// It returns a pollable reconciling operation instead.
	first, err := service.CreateOrganization(ctx, actor, "Acme", idempotencyKey)
	if err != nil {
		t.Fatal(err)
	}
	if first.Status != MutationReconciling || first.OperationID == "" {
		t.Fatalf("first = %#v", first)
	}
	if first.Organization != nil {
		t.Fatal("a reconciling create must not report an organization")
	}

	// A client that resubmits the same request must not trigger a second
	// provider create: the durable operation answers from its reconciling state.
	replay, err := service.CreateOrganization(ctx, actor, "Acme", idempotencyKey)
	if err != nil {
		t.Fatal(err)
	}
	if gateway.createCalls != 1 {
		t.Fatalf("provider create calls = %d, want exactly 1", gateway.createCalls)
	}
	if replay.Status != MutationReconciling {
		t.Fatalf("replay status = %q, want reconciling", replay.Status)
	}
	if replay.Organization != nil {
		t.Fatal("a reconciling operation must not report an organization")
	}
}

func TestDefiniteProviderRejectionFailsTheOperationWithoutMirroringAnything(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	actor := seedUser(t, pool, "person+"+uniqueSuffix()+"@acme.test")
	gateway := &fakeGateway{createErr: &clerkorg.Error{Outcome: clerkorg.OutcomeFailure, Code: clerkorg.CodeRejected}}
	service := newTestService(t, pool, gateway)

	if _, err := service.CreateOrganization(ctx, actor, "Acme", key("create")); !errors.Is(err, ErrForbidden) {
		t.Fatalf("err = %v, want forbidden", err)
	}
	memberships, err := service.Repository().MembershipsForUser(ctx, actor)
	if err != nil {
		t.Fatal(err)
	}
	if len(memberships) != 0 {
		t.Fatalf("rejected create mirrored %d memberships", len(memberships))
	}
}

func TestOrganizationCreationLimitIsEnforced(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	actor := seedUser(t, pool, "person+"+uniqueSuffix()+"@acme.test")
	service := newTestService(t, pool, &fakeGateway{})

	for index := 0; index < MaxOrganizationsPerUser; index++ {
		gateway := &fakeGateway{}
		scoped := newTestService(t, pool, gateway)
		if _, err := scoped.CreateOrganization(ctx, actor, "Workspace", key("create")); err != nil {
			t.Fatalf("create %d: %v", index, err)
		}
		cleanupOrganization(t, pool, gateway.createdID)
	}
	if _, err := service.CreateOrganization(ctx, actor, "One Too Many", key("create")); !errors.Is(err, ErrLimitReached) {
		t.Fatalf("err = %v, want limit reached", err)
	}
}

func TestLastAdminCannotBeDemotedOrRemoved(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	admin := seedUser(t, pool, "admin+"+uniqueSuffix()+"@acme.test")
	gateway := &fakeGateway{}
	service := newTestService(t, pool, gateway)
	created, err := service.CreateOrganization(ctx, admin, "Acme", key("create"))
	if err != nil {
		t.Fatal(err)
	}
	organizationID := created.Organization.ID
	cleanupOrganization(t, pool, organizationID)

	_, _, err = service.UpdateMemberRole(ctx, admin, organizationID, admin, string(RoleMember), key("role"))
	if !errors.Is(err, ErrLastAdminRequired) {
		t.Fatalf("demotion err = %v, want last admin required", err)
	}
	if _, err := service.RemoveMember(ctx, admin, organizationID, admin, key("remove")); !errors.Is(err, ErrLastAdminRequired) {
		t.Fatalf("removal err = %v, want last admin required", err)
	}
	if gateway.updateCalls != 0 || gateway.removeCalls != 0 {
		t.Fatalf("invariant violation reached the provider: update=%d remove=%d", gateway.updateCalls, gateway.removeCalls)
	}
}

func TestSecondAdminMayBeDemotedOnceAnotherAdminExists(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	admin := seedUser(t, pool, "admin+"+uniqueSuffix()+"@acme.test")
	member := seedUser(t, pool, "member+"+uniqueSuffix()+"@acme.test")
	gateway := &fakeGateway{}
	service := newTestService(t, pool, gateway)
	created, err := service.CreateOrganization(ctx, admin, "Acme", key("create"))
	if err != nil {
		t.Fatal(err)
	}
	organizationID := created.Organization.ID
	cleanupOrganization(t, pool, organizationID)
	if err := service.Repository().InTx(ctx, func(tx Querier) error {
		return UpsertMembership(ctx, tx, Membership{
			OrganizationID: organizationID, UserID: member, Role: RoleAdmin,
			ClerkMembershipID: "orgmem_" + uniqueSuffix(),
		})
	}); err != nil {
		t.Fatal(err)
	}

	if _, _, err := service.UpdateMemberRole(ctx, admin, organizationID, member, string(RoleMember), key("role")); err != nil {
		t.Fatal(err)
	}
	updated, err := service.Repository().Membership(ctx, organizationID, member)
	if err != nil {
		t.Fatal(err)
	}
	if updated.Role != RoleMember {
		t.Fatalf("role = %q, want member", updated.Role)
	}
	// The remaining admin is now the last one and must be protected again.
	if _, _, err := service.UpdateMemberRole(ctx, admin, organizationID, admin, string(RoleMember), key("role")); !errors.Is(err, ErrLastAdminRequired) {
		t.Fatalf("err = %v, want last admin required", err)
	}
}

func TestBootstrapReportsRequiredChoiceAndReadyStates(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	actor := seedUser(t, pool, "person+"+uniqueSuffix()+"@acme.test")
	gateway := &fakeGateway{}
	service := newTestService(t, pool, gateway)

	required, err := service.Bootstrap(ctx, actor, "")
	if err != nil {
		t.Fatal(err)
	}
	if required.State != BootstrapOrganizationRequired {
		t.Fatalf("state = %q, want organization_required", required.State)
	}
	if required.SuggestedName != "Acme" {
		t.Fatalf("suggested name = %q, want the registrable domain label", required.SuggestedName)
	}

	created, err := service.CreateOrganization(ctx, actor, "Acme", key("create"))
	if err != nil {
		t.Fatal(err)
	}
	organizationID := created.Organization.ID
	cleanupOrganization(t, pool, organizationID)

	choice, err := service.Bootstrap(ctx, actor, "")
	if err != nil {
		t.Fatal(err)
	}
	if choice.State != BootstrapChoiceRequired || len(choice.Memberships) != 1 {
		t.Fatalf("choice = %#v", choice)
	}
	ready, err := service.Bootstrap(ctx, actor, organizationID)
	if err != nil {
		t.Fatal(err)
	}
	if ready.State != BootstrapReady || ready.Active == nil || ready.Active.ID != organizationID {
		t.Fatalf("ready = %#v", ready)
	}
}

func TestBootstrapNeverCreatesAnOrganizationAsASideEffect(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	actor := seedUser(t, pool, "person+"+uniqueSuffix()+"@acme.test")
	gateway := &fakeGateway{}
	service := newTestService(t, pool, gateway)

	for index := 0; index < 3; index++ {
		if _, err := service.Bootstrap(ctx, actor, ""); err != nil {
			t.Fatal(err)
		}
	}
	if gateway.createCalls != 0 {
		t.Fatalf("bootstrap created %d organizations", gateway.createCalls)
	}
}

func TestBootstrapRepairsAMirrorLagBehindASignedActiveOrganization(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	actor := seedUser(t, pool, "person+"+uniqueSuffix()+"@acme.test")
	organizationID := "org_t" + uniqueSuffix()
	cleanupOrganization(t, pool, organizationID)
	now := time.Now().UTC()
	gateway := &fakeGateway{userComplete: true, userMemberships: []clerkorg.Membership{{
		ID: "orgmem_" + uniqueSuffix(), Role: string(RoleAdmin), UserID: actor,
		Organization: &clerkorg.Organization{ID: organizationID, Name: "Invited Workspace", CreatedAt: now, UpdatedAt: now},
	}}}
	service := newTestService(t, pool, gateway)

	// The signed token already names an organization the webhook has not
	// delivered yet. Sending this user into first-Workspace setup would be wrong.
	result, err := service.Bootstrap(ctx, actor, organizationID)
	if err != nil {
		t.Fatal(err)
	}
	if result.State != BootstrapReady || result.Active == nil || result.Active.ID != organizationID {
		t.Fatalf("bootstrap = %#v", result)
	}
	if result.Active.Role != RoleAdmin {
		t.Fatalf("role = %q", result.Active.Role)
	}
}

func TestBootstrapKeepsMirroredMembershipsWhenTheProviderIsUnavailable(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	actor := seedUser(t, pool, "person+"+uniqueSuffix()+"@acme.test")
	gateway := &fakeGateway{}
	service := newTestService(t, pool, gateway)
	created, err := service.CreateOrganization(ctx, actor, "Acme", key("create"))
	if err != nil {
		t.Fatal(err)
	}
	organizationID := created.Organization.ID
	cleanupOrganization(t, pool, organizationID)

	// A provider outage during reconciliation must never erase memberships
	// Postgres already knows about.
	gateway.listErr = &clerkorg.Error{Outcome: clerkorg.OutcomeUncertain, Code: clerkorg.CodeUnavailable}
	result, err := service.Bootstrap(ctx, actor, "org_tunknown")
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Memberships) != 1 || result.Memberships[0].ID != organizationID {
		t.Fatalf("memberships = %#v", result.Memberships)
	}
	if result.State != BootstrapChoiceRequired {
		t.Fatalf("state = %q", result.State)
	}
}

func TestReconciliationRemovesMembershipsTheProviderNoLongerReports(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	actor := seedUser(t, pool, "person+"+uniqueSuffix()+"@acme.test")
	gateway := &fakeGateway{}
	service := newTestService(t, pool, gateway)
	created, err := service.CreateOrganization(ctx, actor, "Acme", key("create"))
	if err != nil {
		t.Fatal(err)
	}
	organizationID := created.Organization.ID
	cleanupOrganization(t, pool, organizationID)

	// The provider definitively reports no memberships: the person was removed
	// elsewhere, and the listing is complete so absence is proof.
	gateway.userMemberships = nil
	gateway.userComplete = true
	result, err := service.Bootstrap(ctx, actor, "org_tstale")
	if err != nil {
		t.Fatal(err)
	}
	if result.State != BootstrapOrganizationRequired || len(result.Memberships) != 0 {
		t.Fatalf("bootstrap = %#v", result)
	}
}

func TestInviteReportsOneResultPerAddressAndBlocksDuplicates(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	admin := seedUser(t, pool, "admin+"+uniqueSuffix()+"@acme.test")
	gateway := &fakeGateway{}
	service := newTestService(t, pool, gateway)
	created, err := service.CreateOrganization(ctx, admin, "Acme", key("create"))
	if err != nil {
		t.Fatal(err)
	}
	organizationID := created.Organization.ID
	cleanupOrganization(t, pool, organizationID)

	first := "one+" + uniqueSuffix() + "@example.com"
	second := "two+" + uniqueSuffix() + "@example.com"
	if _, _, err := service.Invite(ctx, admin, organizationID, []string{first}, string(RoleMember), key("invite")); err != nil {
		t.Fatal(err)
	}
	results, _, err := service.Invite(ctx, admin, organizationID, []string{first, second}, string(RoleMember), key("invite"))
	if err != nil {
		t.Fatal(err)
	}
	if len(results) != 2 {
		t.Fatalf("results = %#v", results)
	}
	// A duplicate address must not hide the other successful invitation.
	if results[0].Status != "failed" || results[0].SafeCode != ErrInvitationPending.Error() {
		t.Fatalf("duplicate result = %#v", results[0])
	}
	if results[1].Status != "sent" {
		t.Fatalf("second result = %#v", results[1])
	}
}

func TestMemberPaginationIsBoundedAndStableAcrossPages(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	admin := seedUser(t, pool, "admin+"+uniqueSuffix()+"@acme.test")
	gateway := &fakeGateway{}
	service := newTestService(t, pool, gateway)
	created, err := service.CreateOrganization(ctx, admin, "Acme", key("create"))
	if err != nil {
		t.Fatal(err)
	}
	organizationID := created.Organization.ID
	cleanupOrganization(t, pool, organizationID)

	for index := 0; index < 4; index++ {
		member := seedUser(t, pool, "member+"+uniqueSuffix()+"@acme.test")
		if _, err := pool.Exec(ctx, `INSERT INTO organization_memberships
			(organization_id,user_id,role,created_at) VALUES($1,$2,$3,now()+make_interval(secs => $4))`,
			organizationID, member, string(RoleMember), index+1); err != nil {
			t.Fatal(err)
		}
	}

	repository := service.Repository()
	seen := map[string]struct{}{}
	cursor, pages := (*Cursor)(nil), 0
	for {
		page, err := repository.Members(ctx, organizationID, cursor, 2)
		if err != nil {
			t.Fatal(err)
		}
		if len(page.Items) > 2 {
			t.Fatalf("page returned %d items above the requested limit", len(page.Items))
		}
		for _, item := range page.Items {
			if _, duplicate := seen[item.UserID]; duplicate {
				t.Fatalf("member %s appeared on two pages", item.UserID)
			}
			seen[item.UserID] = struct{}{}
		}
		pages++
		if page.NextCursor == "" || pages > 10 {
			break
		}
		cursor, err = DecodeCursor(page.NextCursor)
		if err != nil {
			t.Fatal(err)
		}
	}
	if len(seen) != 5 {
		t.Fatalf("paged over %d members, want 5", len(seen))
	}
}

func TestArchivedOrganizationsDoNotConsumeTheCreationLimit(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	actor := seedUser(t, pool, "person+"+uniqueSuffix()+"@acme.test")
	gateway := &fakeGateway{}
	service := newTestService(t, pool, gateway)
	created, err := service.CreateOrganization(ctx, actor, "Acme", key("create"))
	if err != nil {
		t.Fatal(err)
	}
	organizationID := created.Organization.ID
	cleanupOrganization(t, pool, organizationID)

	if _, err := service.Archive(ctx, actor, organizationID); err != nil {
		t.Fatal(err)
	}
	count, err := service.Repository().CountOrganizationsCreatedBy(ctx, actor)
	if err != nil {
		t.Fatal(err)
	}
	if count != 0 {
		t.Fatalf("archived organizations counted = %d", count)
	}
}

// blockingGateway pauses inside the provider mutation so two concurrent
// membership changes are guaranteed to overlap. Without it the race this test
// covers would only appear intermittently.
type blockingGateway struct {
	fakeGateway
	entered chan struct{}
	release chan struct{}
}

func (g *blockingGateway) UpdateMembership(ctx context.Context, organizationID, userID, role string) (clerkorg.Membership, error) {
	g.entered <- struct{}{}
	<-g.release
	return g.fakeGateway.UpdateMembership(ctx, organizationID, userID, role)
}

func TestConcurrentDemotionsCannotBothRemoveTheLastAdmin(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	first := seedUser(t, pool, "admin1+"+uniqueSuffix()+"@acme.test")
	second := seedUser(t, pool, "admin2+"+uniqueSuffix()+"@acme.test")

	setup := &fakeGateway{}
	created, err := newTestService(t, pool, setup).CreateOrganization(ctx, first, "Acme", key("create"))
	if err != nil {
		t.Fatal(err)
	}
	organizationID := created.Organization.ID
	cleanupOrganization(t, pool, organizationID)
	if err := NewRepository(pool).InTx(ctx, func(tx Querier) error {
		return UpsertMembership(ctx, tx, Membership{
			OrganizationID: organizationID, UserID: second, Role: RoleAdmin,
			ClerkMembershipID: "orgmem_" + uniqueSuffix(),
		})
	}); err != nil {
		t.Fatal(err)
	}

	gateway := &blockingGateway{entered: make(chan struct{}, 2), release: make(chan struct{})}
	service := newTestService(t, pool, gateway)

	type result struct{ err error }
	results := make(chan result, 2)
	demote := func(actor, target string) {
		_, _, err := service.UpdateMemberRole(ctx, actor, organizationID, target, string(RoleMember), key("role"))
		results <- result{err: err}
	}
	go demote(first, first)
	// The first demotion is now parked inside the provider call while holding
	// the organization lock. The second must serialize behind it and therefore
	// observe the post-demotion administrator count.
	<-gateway.entered
	go demote(second, second)

	select {
	case <-gateway.entered:
		t.Fatal("a second demotion reached the provider while the first was still in flight")
	case <-time.After(750 * time.Millisecond):
	}
	close(gateway.release)

	succeeded, denied := 0, 0
	for i := 0; i < 2; i++ {
		outcome := <-results
		switch {
		case outcome.err == nil:
			succeeded++
		case errors.Is(outcome.err, ErrLastAdminRequired):
			denied++
		default:
			t.Fatalf("unexpected demotion error: %v", outcome.err)
		}
	}
	if succeeded != 1 || denied != 1 {
		t.Fatalf("succeeded=%d denied=%d, want exactly one of each", succeeded, denied)
	}

	admins, err := CountActiveAdmins(ctx, NewRepository(pool).pool, organizationID)
	if err != nil {
		t.Fatal(err)
	}
	if admins != 1 {
		t.Fatalf("active admins = %d, want the invariant to preserve exactly one", admins)
	}
}

func TestLastAdminGuardDeniesWhenProviderStateCannotBeRefreshed(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	admin := seedUser(t, pool, "admin+"+uniqueSuffix()+"@acme.test")
	other := seedUser(t, pool, "admin2+"+uniqueSuffix()+"@acme.test")
	gateway := &fakeGateway{}
	service := newTestService(t, pool, gateway)
	created, err := service.CreateOrganization(ctx, admin, "Acme", key("create"))
	if err != nil {
		t.Fatal(err)
	}
	organizationID := created.Organization.ID
	cleanupOrganization(t, pool, organizationID)
	if err := service.Repository().InTx(ctx, func(tx Querier) error {
		return UpsertMembership(ctx, tx, Membership{
			OrganizationID: organizationID, UserID: other, Role: RoleAdmin,
			ClerkMembershipID: "orgmem_" + uniqueSuffix(),
		})
	}); err != nil {
		t.Fatal(err)
	}

	// The mirror says two admins, but the provider cannot confirm it. Allowing
	// the demotion on unverifiable state could strand the organization with no
	// administrator, so the safe direction is to deny.
	gateway.orgListErr = &clerkorg.Error{Outcome: clerkorg.OutcomeUncertain, Code: clerkorg.CodeUnavailable}
	_, _, err = service.UpdateMemberRole(ctx, admin, organizationID, other, string(RoleMember), key("role"))
	if !errors.Is(err, ErrCloudUnavailable) {
		t.Fatalf("err = %v, want cloud unavailable", err)
	}
	if gateway.updateCalls != 0 {
		t.Fatalf("an unverifiable demotion reached the provider %d times", gateway.updateCalls)
	}
}

func TestLastAdminGuardTrustsExactProviderStateOverAStaleMirror(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	admin := seedUser(t, pool, "admin+"+uniqueSuffix()+"@acme.test")
	departed := seedUser(t, pool, "gone+"+uniqueSuffix()+"@acme.test")
	gateway := &fakeGateway{}
	service := newTestService(t, pool, gateway)
	created, err := service.CreateOrganization(ctx, admin, "Acme", key("create"))
	if err != nil {
		t.Fatal(err)
	}
	organizationID := created.Organization.ID
	cleanupOrganization(t, pool, organizationID)
	// The mirror still believes a second admin exists, for example because a
	// break-glass Dashboard removal never reached this instance.
	if err := service.Repository().InTx(ctx, func(tx Querier) error {
		return UpsertMembership(ctx, tx, Membership{
			OrganizationID: organizationID, UserID: departed, Role: RoleAdmin,
			ClerkMembershipID: "orgmem_" + uniqueSuffix(),
		})
	}); err != nil {
		t.Fatal(err)
	}

	// The provider reports the truth: only one administrator remains.
	gateway.orgComplete = true
	gateway.orgMemberships = []clerkorg.Membership{{
		ID: "orgmem_" + uniqueSuffix(), OrganizationID: organizationID,
		UserID: admin, Role: string(RoleAdmin),
	}}

	_, _, err = service.UpdateMemberRole(ctx, admin, organizationID, admin, string(RoleMember), key("role"))
	if !errors.Is(err, ErrLastAdminRequired) {
		t.Fatalf("err = %v, want last admin required", err)
	}
	// The refresh must also have repaired the stale mirror row.
	if _, err := service.Repository().Membership(ctx, organizationID, departed); !errors.Is(err, ErrMemberNotFound) {
		t.Fatalf("stale membership was not repaired: %v", err)
	}
}

func TestAReconcilingCreateSettlesFromExactProviderState(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	actor := seedUser(t, pool, "person+"+uniqueSuffix()+"@acme.test")
	gateway := &fakeGateway{createErr: &clerkorg.Error{Outcome: clerkorg.OutcomeUncertain, Code: clerkorg.CodeUnavailable}}
	service := newTestService(t, pool, gateway)

	pending, err := service.CreateOrganization(ctx, actor, "Acme", key("create"))
	if err != nil {
		t.Fatal(err)
	}
	if pending.Status != MutationReconciling {
		t.Fatalf("status = %q, want reconciling", pending.Status)
	}

	// The create actually did take effect at the provider; only the response
	// was lost. The organization carries Exec's operation stamp, which is the
	// exact link back to the unsettled operation.
	organizationID := "org_t" + uniqueSuffix()
	cleanupOrganization(t, pool, organizationID)
	now := time.Now().UTC()
	gateway.userComplete = true
	gateway.userMemberships = []clerkorg.Membership{{
		ID: "orgmem_" + uniqueSuffix(), Role: string(RoleAdmin), UserID: actor,
		Organization: &clerkorg.Organization{
			ID: organizationID, Name: "Acme", CreatedBy: actor,
			CreatedAt: now, UpdatedAt: now, ExecOperationID: pending.OperationID,
		},
	}}
	// Polling before the grace period must not conclude anything.
	service.now = func() time.Time { return now }
	early, err := service.MutationStatus(ctx, actor, pending.OperationID)
	if err != nil {
		t.Fatal(err)
	}
	if early.Status != MutationReconciling {
		t.Fatalf("early poll settled the operation as %q", early.Status)
	}

	service.now = func() time.Time { return now.Add(time.Minute) }
	settled, err := service.MutationStatus(ctx, actor, pending.OperationID)
	if err != nil {
		t.Fatal(err)
	}
	if settled.Status != MutationSucceeded || settled.ProviderResourceID != organizationID {
		t.Fatalf("settled = %#v", settled)
	}
	if gateway.createCalls != 1 {
		t.Fatalf("resolution called the provider create %d times", gateway.createCalls)
	}
	// The mirror must now carry the organization and the creator's membership.
	summary, err := service.summaryFor(ctx, organizationID, actor)
	if err != nil {
		t.Fatal(err)
	}
	if summary.Role != RoleAdmin {
		t.Fatalf("resolved role = %q", summary.Role)
	}
}

func TestAReconcilingCreateThatNeverTookEffectSettlesAsFailed(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	actor := seedUser(t, pool, "person+"+uniqueSuffix()+"@acme.test")
	gateway := &fakeGateway{createErr: &clerkorg.Error{Outcome: clerkorg.OutcomeUncertain, Code: clerkorg.CodeUnavailable}}
	service := newTestService(t, pool, gateway)

	pending, err := service.CreateOrganization(ctx, actor, "Acme", key("create"))
	if err != nil {
		t.Fatal(err)
	}
	// The provider definitively holds no organization stamped with this
	// operation, and the creator is always a member of what they create, so the
	// create provably never took effect.
	gateway.userComplete = true
	service.now = func() time.Time { return time.Now().Add(time.Minute) }

	settled, err := service.MutationStatus(ctx, actor, pending.OperationID)
	if err != nil {
		t.Fatal(err)
	}
	if settled.Status != MutationFailed {
		t.Fatalf("status = %q, want failed", settled.Status)
	}
}

func TestATruncatedProviderListingNeverConcludesACreateFailed(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	actor := seedUser(t, pool, "person+"+uniqueSuffix()+"@acme.test")
	gateway := &fakeGateway{createErr: &clerkorg.Error{Outcome: clerkorg.OutcomeUncertain, Code: clerkorg.CodeUnavailable}}
	service := newTestService(t, pool, gateway)

	pending, err := service.CreateOrganization(ctx, actor, "Acme", key("create"))
	if err != nil {
		t.Fatal(err)
	}
	// Absence from a truncated listing proves nothing, so the operation must
	// stay unsettled rather than be reported as a failure that never happened.
	gateway.userComplete = false
	service.now = func() time.Time { return time.Now().Add(time.Minute) }

	settled, err := service.MutationStatus(ctx, actor, pending.OperationID)
	if err != nil {
		t.Fatal(err)
	}
	if settled.Status != MutationReconciling {
		t.Fatalf("status = %q, want reconciling", settled.Status)
	}
}

func TestAnUnreachableProviderLeavesAnOperationUnsettled(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	actor := seedUser(t, pool, "person+"+uniqueSuffix()+"@acme.test")
	gateway := &fakeGateway{createErr: &clerkorg.Error{Outcome: clerkorg.OutcomeUncertain, Code: clerkorg.CodeUnavailable}}
	service := newTestService(t, pool, gateway)

	pending, err := service.CreateOrganization(ctx, actor, "Acme", key("create"))
	if err != nil {
		t.Fatal(err)
	}
	gateway.listErr = &clerkorg.Error{Outcome: clerkorg.OutcomeUncertain, Code: clerkorg.CodeUnavailable}
	service.now = func() time.Time { return time.Now().Add(time.Minute) }

	settled, err := service.MutationStatus(ctx, actor, pending.OperationID)
	if err != nil {
		t.Fatal(err)
	}
	if settled.Status != MutationReconciling {
		t.Fatalf("status = %q, want the operation left unsettled", settled.Status)
	}
}
