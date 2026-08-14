package organizations

import (
	"context"
	"os"
	"strconv"
	"sync/atomic"
	"testing"
	"time"

	"github.com/exec/api/internal/clerkorg"
	"github.com/jackc/pgx/v5/pgxpool"
)

// testPool opens the local development database used by every integration
// test in this package. Tests skip cleanly when it is not configured.
func testPool(t *testing.T) *pgxpool.Pool {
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
	return pool
}

var sequence atomic.Int64

func uniqueSuffix() string {
	return strconv.FormatInt(time.Now().UnixNano(), 36) + strconv.FormatInt(sequence.Add(1), 36)
}

// seedUser inserts a mirrored user and removes it, and everything that
// cascades from it, when the test finishes.
func seedUser(t *testing.T, pool *pgxpool.Pool, email string) string {
	t.Helper()
	userID := "user_t" + uniqueSuffix()
	ctx := context.Background()
	if _, err := pool.Exec(ctx, `INSERT INTO users(id,email,email_verified,display_name,given_name)
		VALUES($1,$2,true,'Test Person','Test')`, userID, email); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `DELETE FROM users WHERE id=$1`, userID)
	})
	return userID
}

// cleanupOrganization removes an organization and its dependent rows.
func cleanupOrganization(t *testing.T, pool *pgxpool.Pool, organizationID string) {
	t.Helper()
	t.Cleanup(func() {
		ctx := context.Background()
		_, _ = pool.Exec(ctx, `DELETE FROM organization_mutations WHERE organization_id=$1`, organizationID)
		_, _ = pool.Exec(ctx, `DELETE FROM organizations WHERE id=$1`, organizationID)
	})
}

// userMirrorStub satisfies the service's FK-repair dependency without touching
// the users package, keeping this package's tests focused.
type userMirrorStub struct{ pool *pgxpool.Pool }

func (m userMirrorStub) EnsureUser(ctx context.Context, userID string) error {
	_, err := m.pool.Exec(ctx, `INSERT INTO users(id) VALUES($1) ON CONFLICT (id) DO NOTHING`, userID)
	return err
}

// fakeGateway is a deterministic provider double. It records every call so a
// test can prove that a replayed request never reaches the provider twice.
type fakeGateway struct {
	createCalls     int
	updateCalls     int
	removeCalls     int
	inviteCalls     int
	createErr       error
	updateErr       error
	removeErr       error
	inviteErr       error
	createdID       string
	createdRole     string
	userMemberships []clerkorg.Membership
	userComplete    bool
	orgMemberships  []clerkorg.Membership
	orgComplete     bool
	listErr         error
	orgListErr      error
	// orgListCalls counts provider reads taken for the last-admin invariant.
	orgListCalls int
}

func (g *fakeGateway) CreateOrganization(_ context.Context, input clerkorg.CreateOrganizationInput) (clerkorg.Organization, clerkorg.Membership, error) {
	g.createCalls++
	if g.createErr != nil {
		return clerkorg.Organization{}, clerkorg.Membership{}, g.createErr
	}
	id := g.createdID
	if id == "" {
		id = "org_t" + uniqueSuffix()
		g.createdID = id
	}
	role := g.createdRole
	if role == "" {
		role = string(RoleAdmin)
	}
	now := time.Now().UTC()
	return clerkorg.Organization{
			ID: id, Name: input.Name, Slug: "slug", CreatedBy: input.CreatedByUserID,
			CreatedAt: now, UpdatedAt: now,
		}, clerkorg.Membership{
			ID: "orgmem_t" + uniqueSuffix(), OrganizationID: id,
			UserID: input.CreatedByUserID, Role: role,
		}, nil
}

func (g *fakeGateway) GetOrganization(_ context.Context, organizationID string) (clerkorg.Organization, error) {
	return clerkorg.Organization{ID: organizationID, Name: "Acme"}, nil
}

func (g *fakeGateway) UpdateOrganization(_ context.Context, organizationID string, input clerkorg.UpdateOrganizationInput) (clerkorg.Organization, error) {
	g.updateCalls++
	if g.updateErr != nil {
		return clerkorg.Organization{}, g.updateErr
	}
	return clerkorg.Organization{ID: organizationID, Name: input.Name, UpdatedAt: time.Now().UTC()}, nil
}

func (g *fakeGateway) ListOrganizationMemberships(context.Context, string, int) (clerkorg.MembershipPage, error) {
	g.orgListCalls++
	if g.orgListErr != nil {
		return clerkorg.MembershipPage{}, g.orgListErr
	}
	// Default to a complete empty listing only when the test supplied nothing,
	// so an unconfigured fake cannot silently delete mirrored memberships.
	return clerkorg.MembershipPage{Memberships: g.orgMemberships, Complete: g.orgComplete}, nil
}

func (g *fakeGateway) ListUserMemberships(context.Context, string, int) (clerkorg.MembershipPage, error) {
	if g.listErr != nil {
		return clerkorg.MembershipPage{}, g.listErr
	}
	return clerkorg.MembershipPage{Memberships: g.userMemberships, Complete: g.userComplete}, nil
}

func (g *fakeGateway) UpdateMembership(_ context.Context, organizationID, userID, role string) (clerkorg.Membership, error) {
	g.updateCalls++
	if g.updateErr != nil {
		return clerkorg.Membership{}, g.updateErr
	}
	return clerkorg.Membership{ID: "orgmem_t" + uniqueSuffix(), OrganizationID: organizationID, UserID: userID, Role: role}, nil
}

func (g *fakeGateway) RemoveMembership(context.Context, string, string) error {
	g.removeCalls++
	return g.removeErr
}

func (g *fakeGateway) CreateInvitation(_ context.Context, input clerkorg.CreateInvitationInput) (clerkorg.Invitation, error) {
	g.inviteCalls++
	if g.inviteErr != nil {
		return clerkorg.Invitation{}, g.inviteErr
	}
	return clerkorg.Invitation{
		ID: "orginv_t" + uniqueSuffix(), OrganizationID: input.OrganizationID,
		Email: input.Email, Role: input.Role, Status: "pending",
	}, nil
}

func (g *fakeGateway) GetInvitation(_ context.Context, organizationID, invitationID string) (clerkorg.Invitation, error) {
	return clerkorg.Invitation{ID: invitationID, OrganizationID: organizationID, Status: "pending"}, nil
}

func (g *fakeGateway) RevokeInvitation(_ context.Context, organizationID, invitationID, _ string) (clerkorg.Invitation, error) {
	return clerkorg.Invitation{
		ID: invitationID, OrganizationID: organizationID, Email: "person@example.com",
		Role: string(RoleMember), Status: "revoked",
	}, nil
}

var _ clerkorg.Gateway = (*fakeGateway)(nil)

func newTestService(t *testing.T, pool *pgxpool.Pool, gateway clerkorg.Gateway) *Service {
	t.Helper()
	return NewService(NewRepository(pool), gateway, userMirrorStub{pool: pool}, nil)
}

func key(prefix string) string { return prefix + "-" + uniqueSuffix() + "-padding" }
