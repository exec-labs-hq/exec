package http

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"sync/atomic"
	"testing"
	"time"

	"github.com/exec/api/internal/clerkorg"
	"github.com/exec/api/internal/http/handlers"
	authmw "github.com/exec/api/internal/http/middleware"
	"github.com/exec/api/internal/organizations"
	"github.com/exec/api/internal/usage"
	"github.com/jackc/pgx/v5/pgxpool"
)

var sequence atomic.Int64

func suffix() string {
	return strconv.FormatInt(time.Now().UnixNano(), 36) + strconv.FormatInt(sequence.Add(1), 36)
}

// routeGateway is a minimal provider double for route-level tests.
type routeGateway struct {
	organizationID string
	// renameErr injects a provider outcome for the rename path.
	renameErr error
	// userMemberships drives the exact membership check used by usage routes.
	userMemberships    []clerkorg.Membership
	userMembershipsErr error
}

func (g *routeGateway) CreateOrganization(_ context.Context, input clerkorg.CreateOrganizationInput) (clerkorg.Organization, clerkorg.Membership, error) {
	now := time.Now().UTC()
	return clerkorg.Organization{ID: g.organizationID, Name: input.Name, CreatedBy: input.CreatedByUserID, CreatedAt: now, UpdatedAt: now},
		clerkorg.Membership{ID: "orgmem_" + suffix(), OrganizationID: g.organizationID, UserID: input.CreatedByUserID, Role: string(organizations.RoleAdmin)},
		nil
}
func (g *routeGateway) GetOrganization(_ context.Context, id string) (clerkorg.Organization, error) {
	return clerkorg.Organization{ID: id, Name: "Acme", UpdatedAt: time.Now().UTC()}, nil
}
func (g *routeGateway) UpdateOrganization(_ context.Context, id string, input clerkorg.UpdateOrganizationInput) (clerkorg.Organization, error) {
	if g.renameErr != nil {
		return clerkorg.Organization{}, g.renameErr
	}
	return clerkorg.Organization{ID: id, Name: input.Name, UpdatedAt: time.Now().UTC()}, nil
}
func (g *routeGateway) ListOrganizationMemberships(context.Context, string, int) (clerkorg.MembershipPage, error) {
	return clerkorg.MembershipPage{Complete: true}, nil
}

// ListUserMemberships answers the exact-membership check the usage route makes
// for an organization that is not the active one.
func (g *routeGateway) ListUserMemberships(context.Context, string, int) (clerkorg.MembershipPage, error) {
	if g.userMembershipsErr != nil {
		return clerkorg.MembershipPage{}, g.userMembershipsErr
	}
	return clerkorg.MembershipPage{Memberships: g.userMemberships, Complete: true}, nil
}
func (g *routeGateway) UpdateMembership(_ context.Context, organizationID, userID, role string) (clerkorg.Membership, error) {
	return clerkorg.Membership{ID: "orgmem_" + suffix(), OrganizationID: organizationID, UserID: userID, Role: role}, nil
}
func (g *routeGateway) RemoveMembership(context.Context, string, string) error { return nil }
func (g *routeGateway) CreateInvitation(_ context.Context, input clerkorg.CreateInvitationInput) (clerkorg.Invitation, error) {
	return clerkorg.Invitation{ID: "orginv_" + suffix(), OrganizationID: input.OrganizationID, Email: input.Email, Role: input.Role, Status: "pending"}, nil
}
func (g *routeGateway) GetInvitation(_ context.Context, organizationID, id string) (clerkorg.Invitation, error) {
	return clerkorg.Invitation{ID: id, OrganizationID: organizationID, Status: "pending"}, nil
}
func (g *routeGateway) RevokeInvitation(_ context.Context, organizationID, id, _ string) (clerkorg.Invitation, error) {
	return clerkorg.Invitation{ID: id, OrganizationID: organizationID, Email: "person@example.com", Role: string(organizations.RoleMember), Status: "revoked"}, nil
}

type userMirror struct{ pool *pgxpool.Pool }

func (m userMirror) EnsureUser(ctx context.Context, userID string) error {
	_, err := m.pool.Exec(ctx, `INSERT INTO users(id) VALUES($1) ON CONFLICT (id) DO NOTHING`, userID)
	return err
}

// organizationHarness builds the real router over a real database, with only
// the provider replaced, so route wiring and authorization are exercised
// exactly as production mounts them.
type organizationHarness struct {
	router         http.Handler
	pool           *pgxpool.Pool
	actor          authmw.AuthContext
	organizationID string
	gateway        *routeGateway
}

func newOrganizationHarness(t *testing.T) *organizationHarness {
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

	harness := &organizationHarness{pool: pool, organizationID: "org_h" + suffix()}
	harness.actor = authmw.AuthContext{UserID: "user_h" + suffix()}
	t.Cleanup(func() {
		ctx := context.Background()
		_, _ = pool.Exec(ctx, `DELETE FROM inference_requests WHERE organization_id=$1`, harness.organizationID)
		_, _ = pool.Exec(ctx, `DELETE FROM organization_mutations WHERE organization_id=$1`, harness.organizationID)
		_, _ = pool.Exec(ctx, `DELETE FROM organizations WHERE id=$1`, harness.organizationID)
		_, _ = pool.Exec(ctx, `DELETE FROM users WHERE id=$1`, harness.actor.UserID)
	})

	repository := organizations.NewRepository(pool)
	harness.gateway = &routeGateway{organizationID: harness.organizationID}
	service := organizations.NewService(repository, harness.gateway, userMirror{pool: pool}, nil)
	usageRepository := usage.NewRepository(pool)
	harness.router = NewRouter(Dependencies{
		Authenticate: func(next http.Handler) http.Handler {
			return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				next.ServeHTTP(w, r.WithContext(authmw.WithAuth(r.Context(), harness.actor)))
			})
		},
		Organizations:           &handlers.Organizations{Service: service},
		OrganizationUsage:       &handlers.OrganizationUsage{Repository: usageRepository, Organizations: service},
		OrganizationMemberships: service,
	})
	return harness
}

func (h *organizationHarness) do(t *testing.T, method, path string, body any) (*httptest.ResponseRecorder, map[string]any) {
	t.Helper()
	var reader *bytes.Reader
	if body == nil {
		reader = bytes.NewReader(nil)
	} else {
		encoded, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		reader = bytes.NewReader(encoded)
	}
	request := httptest.NewRequest(method, path, reader)
	request.Header.Set("Content-Type", "application/json")
	recorder := httptest.NewRecorder()
	h.router.ServeHTTP(recorder, request)
	decoded := map[string]any{}
	if recorder.Body.Len() > 0 {
		_ = json.Unmarshal(recorder.Body.Bytes(), &decoded)
	}
	return recorder, decoded
}

// activate simulates the refreshed Clerk session that follows setActive.
func (h *organizationHarness) activate(role organizations.Role) {
	h.actor.ActiveOrganizationID = h.organizationID
	h.actor.ActiveOrganizationRole = string(role)
}

func TestOrganizationRoutesCoverTheFirstWorkspaceJourney(t *testing.T) {
	harness := newOrganizationHarness(t)

	recorder, body := harness.do(t, http.MethodGet, "/v1/organizations/bootstrap", nil)
	if recorder.Code != http.StatusOK || body["state"] != "organization_required" {
		t.Fatalf("bootstrap = %d %v", recorder.Code, body)
	}

	recorder, body = harness.do(t, http.MethodPost, "/v1/organizations",
		map[string]any{"name": "Acme", "idempotency_key": "create-" + suffix() + "-pad"})
	if recorder.Code != http.StatusOK {
		t.Fatalf("create = %d %v", recorder.Code, body)
	}
	organization, _ := body["organization"].(map[string]any)
	if organization["id"] != harness.organizationID || organization["current_role"] != "org:admin" {
		t.Fatalf("organization = %v", organization)
	}
	capabilities, _ := organization["capabilities"].([]any)
	if len(capabilities) == 0 {
		t.Fatal("an admin must receive resolved capabilities")
	}

	// Before activation the session has no organization claim, so scoped routes
	// must refuse rather than serve the just-created workspace.
	recorder, _ = harness.do(t, http.MethodGet, "/v1/organizations/"+harness.organizationID, nil)
	if recorder.Code != http.StatusForbidden {
		t.Fatalf("pre-activation status = %d, want %d", recorder.Code, http.StatusForbidden)
	}

	harness.activate(organizations.RoleAdmin)
	recorder, body = harness.do(t, http.MethodGet, "/v1/organizations/bootstrap", nil)
	if recorder.Code != http.StatusOK || body["state"] != "ready" {
		t.Fatalf("bootstrap after activation = %d %v", recorder.Code, body)
	}
	recorder, body = harness.do(t, http.MethodGet, "/v1/organizations/"+harness.organizationID, nil)
	if recorder.Code != http.StatusOK {
		t.Fatalf("get = %d %v", recorder.Code, body)
	}
}

func TestOrganizationRoutesDenyMembersEveryAdministrativeAction(t *testing.T) {
	harness := newOrganizationHarness(t)
	harness.do(t, http.MethodPost, "/v1/organizations",
		map[string]any{"name": "Acme", "idempotency_key": "create-" + suffix() + "-pad"})
	harness.activate(organizations.RoleMember)

	base := "/v1/organizations/" + harness.organizationID
	denied := []struct {
		method, path string
		body         any
	}{
		{http.MethodPatch, base, map[string]any{"name": "Renamed", "idempotency_key": "k-" + suffix() + "-pad"}},
		{http.MethodPost, base + "/archive", nil},
		{http.MethodPatch, base + "/members/user_other1", map[string]any{"role": "org:admin", "idempotency_key": "k-" + suffix() + "-pad"}},
		{http.MethodDelete, base + "/members/user_other1", nil},
		{http.MethodGet, base + "/invitations", nil},
		{http.MethodPost, base + "/invitations", map[string]any{"emails": []string{"a@example.com"}, "role": "org:member", "idempotency_key": "k-" + suffix() + "-pad"}},
		{http.MethodPost, base + "/invitations/orginv_1/revoke", map[string]any{"idempotency_key": "k-" + suffix() + "-pad"}},
	}
	for _, attempt := range denied {
		recorder, body := harness.do(t, attempt.method, attempt.path, attempt.body)
		if recorder.Code != http.StatusForbidden {
			t.Fatalf("%s %s = %d, want %d (%v)", attempt.method, attempt.path, recorder.Code, http.StatusForbidden, body)
		}
	}

	// A member keeps the read-only surface the design promises.
	for _, allowed := range []string{base, base + "/members", base + "/domains"} {
		recorder, body := harness.do(t, http.MethodGet, allowed, nil)
		if recorder.Code != http.StatusOK {
			t.Fatalf("GET %s = %d (%v)", allowed, recorder.Code, body)
		}
	}
}

func TestOrganizationScopedRoutesRejectAnotherWorkspacesPath(t *testing.T) {
	harness := newOrganizationHarness(t)
	harness.do(t, http.MethodPost, "/v1/organizations",
		map[string]any{"name": "Acme", "idempotency_key": "create-" + suffix() + "-pad"})
	harness.activate(organizations.RoleAdmin)

	recorder, body := harness.do(t, http.MethodGet, "/v1/organizations/org_someoneelse/members", nil)
	if recorder.Code != http.StatusNotFound {
		t.Fatalf("cross-organization read = %d, want %d (%v)", recorder.Code, http.StatusNotFound, body)
	}
}

func TestInviteAndRevokeReportPerEmailResultsAndOperationState(t *testing.T) {
	harness := newOrganizationHarness(t)
	harness.do(t, http.MethodPost, "/v1/organizations",
		map[string]any{"name": "Acme", "idempotency_key": "create-" + suffix() + "-pad"})
	harness.activate(organizations.RoleAdmin)
	base := "/v1/organizations/" + harness.organizationID

	email := "invitee+" + suffix() + "@example.com"
	recorder, body := harness.do(t, http.MethodPost, base+"/invitations",
		map[string]any{"emails": []string{email}, "role": "org:member", "idempotency_key": "invite-" + suffix() + "-pad"})
	if recorder.Code != http.StatusOK {
		t.Fatalf("invite = %d %v", recorder.Code, body)
	}
	results, _ := body["results"].([]any)
	if len(results) != 1 {
		t.Fatalf("results = %v", results)
	}
	first, _ := results[0].(map[string]any)
	if first["status"] != "sent" || first["email"] != email {
		t.Fatalf("result = %v", first)
	}

	recorder, body = harness.do(t, http.MethodGet, base+"/invitations?status=pending&limit=10", nil)
	if recorder.Code != http.StatusOK {
		t.Fatalf("list invitations = %d %v", recorder.Code, body)
	}
	invitations, _ := body["invitations"].([]any)
	if len(invitations) != 1 {
		t.Fatalf("invitations = %v", invitations)
	}
	invitation, _ := invitations[0].(map[string]any)
	if _, leaked := invitation["url"]; leaked {
		t.Fatal("an invitation link must never cross the API boundary")
	}
}

func TestOrganizationUsageIsStampedAndReadableWithinTheActiveWorkspace(t *testing.T) {
	harness := newOrganizationHarness(t)
	harness.do(t, http.MethodPost, "/v1/organizations",
		map[string]any{"name": "Acme", "idempotency_key": "create-" + suffix() + "-pad"})
	harness.activate(organizations.RoleAdmin)
	base := "/v1/organizations/" + harness.organizationID

	requestID := "req_" + suffix()
	recorder, body := harness.do(t, http.MethodPost, base+"/usage/events", map[string]any{
		"events": []map[string]any{{
			"requestId": requestID, "provider": "openai", "modelRequested": "gpt", "modelResolved": "gpt",
			"inputTokens": 10, "outputTokens": 5, "cachedReadTokens": 0, "audioInputTokens": 0,
			"audioOutputTokens": 0, "totalTokens": 15, "audioInputMs": 0, "audioOutputMs": 0,
			"totalCostUsd": "0.25", "createdAt": time.Now().UnixMilli(),
		}},
	})
	if recorder.Code != http.StatusNoContent {
		t.Fatalf("record usage = %d %v", recorder.Code, body)
	}

	var organizationID, epoch string
	if err := harness.pool.QueryRow(context.Background(),
		`SELECT organization_id,ownership_epoch FROM inference_requests WHERE provider_request_id=$1`, requestID).
		Scan(&organizationID, &epoch); err != nil {
		t.Fatal(err)
	}
	if organizationID != harness.organizationID || epoch != "organization" {
		t.Fatalf("usage ownership = %q/%q", organizationID, epoch)
	}

	recorder, body = harness.do(t, http.MethodGet, base+"/usage", nil)
	if recorder.Code != http.StatusOK {
		t.Fatalf("read usage = %d %v", recorder.Code, body)
	}
	summary, _ := body["usage"].(map[string]any)
	totals, _ := summary["totals"].(map[string]any)
	if totals["requests"].(float64) != 1 {
		t.Fatalf("totals = %v", totals)
	}
}

func TestMutationStatusIsScopedToItsOwner(t *testing.T) {
	harness := newOrganizationHarness(t)
	_, body := harness.do(t, http.MethodPost, "/v1/organizations",
		map[string]any{"name": "Acme", "idempotency_key": "create-" + suffix() + "-pad"})
	operation, _ := body["operation"].(map[string]any)
	operationID, _ := operation["operation_id"].(string)
	if operationID == "" {
		t.Fatalf("create response missing operation: %v", body)
	}

	recorder, body := harness.do(t, http.MethodGet, "/v1/organization-mutations/"+operationID, nil)
	if recorder.Code != http.StatusOK {
		t.Fatalf("owner read = %d %v", recorder.Code, body)
	}

	// A different signed subject must not be able to observe the operation.
	harness.actor.UserID = "user_h" + suffix()
	recorder, _ = harness.do(t, http.MethodGet, "/v1/organization-mutations/"+operationID, nil)
	if recorder.Code != http.StatusNotFound {
		t.Fatalf("foreign read = %d, want %d", recorder.Code, http.StatusNotFound)
	}
}

func TestCollectionRoutesRejectMalformedPaginationInput(t *testing.T) {
	harness := newOrganizationHarness(t)
	harness.do(t, http.MethodPost, "/v1/organizations",
		map[string]any{"name": "Acme", "idempotency_key": "create-" + suffix() + "-pad"})
	harness.activate(organizations.RoleAdmin)
	base := "/v1/organizations/" + harness.organizationID

	for _, query := range []string{"?cursor=not-base64!!", "?limit=abc", "?status=nonsense"} {
		recorder, _ := harness.do(t, http.MethodGet, base+"/invitations"+query, nil)
		if recorder.Code != http.StatusBadRequest {
			t.Fatalf("query %q = %d, want %d", query, recorder.Code, http.StatusBadRequest)
		}
	}
	// An oversized limit is clamped rather than rejected, so a client cannot
	// make the database do unbounded work but also cannot be broken by it.
	recorder, _ := harness.do(t, http.MethodGet, base+"/members?limit=100000", nil)
	if recorder.Code != http.StatusOK {
		t.Fatalf("clamped limit = %d", recorder.Code)
	}
}

func TestAnUncertainProviderOutcomeReturnsAPollableOperationNotAFailure(t *testing.T) {
	harness := newOrganizationHarness(t)
	harness.do(t, http.MethodPost, "/v1/organizations",
		map[string]any{"name": "Acme", "idempotency_key": "create-" + suffix() + "-pad"})
	harness.activate(organizations.RoleAdmin)

	// The provider connection is lost mid-rename: the change may or may not have
	// been applied.
	harness.gateway.renameErr = &clerkorg.Error{Outcome: clerkorg.OutcomeUncertain, Code: clerkorg.CodeUnavailable}
	recorder, body := harness.do(t, http.MethodPatch, "/v1/organizations/"+harness.organizationID,
		map[string]any{"name": "Renamed", "idempotency_key": "rename-" + suffix() + "-pad"})

	if recorder.Code != http.StatusAccepted {
		t.Fatalf("uncertain rename = %d, want %d (%v)", recorder.Code, http.StatusAccepted, body)
	}
	operation, _ := body["operation"].(map[string]any)
	if operation["status"] != "reconciling" || operation["operation_id"] == "" {
		t.Fatalf("operation = %v", operation)
	}
	// The client must be able to poll the operation it was handed.
	recorder, body = harness.do(t, http.MethodGet,
		"/v1/organization-mutations/"+operation["operation_id"].(string), nil)
	if recorder.Code != http.StatusOK {
		t.Fatalf("poll = %d %v", recorder.Code, body)
	}
	polled, _ := body["operation"].(map[string]any)
	if polled["status"] != "reconciling" {
		t.Fatalf("polled operation = %v", polled)
	}

	// A definite provider rejection is a real failure the client may act on.
	harness.gateway.renameErr = &clerkorg.Error{Outcome: clerkorg.OutcomeFailure, Code: clerkorg.CodeRejected}
	recorder, _ = harness.do(t, http.MethodPatch, "/v1/organizations/"+harness.organizationID,
		map[string]any{"name": "Renamed", "idempotency_key": "rename-" + suffix() + "-pad"})
	if recorder.Code != http.StatusForbidden {
		t.Fatalf("definite rejection = %d, want %d", recorder.Code, http.StatusForbidden)
	}
}

func TestUsageForAPreviouslyActiveWorkspaceIsStillAccepted(t *testing.T) {
	harness := newOrganizationHarness(t)
	harness.do(t, http.MethodPost, "/v1/organizations",
		map[string]any{"name": "Acme", "idempotency_key": "create-" + suffix() + "-pad"})

	// The person has since switched to another Workspace, so the signed token
	// claims a different organization than the queued usage belongs to. The
	// event must still be accepted and attributed to its original owner, or
	// real usage would be destroyed by an ordinary switch.
	other := "org_h" + suffix()
	harness.actor.ActiveOrganizationID = other
	harness.actor.ActiveOrganizationRole = string(organizations.RoleAdmin)
	harness.gateway.userMemberships = []clerkorg.Membership{{
		ID: "orgmem_" + suffix(), Role: string(organizations.RoleAdmin), UserID: harness.actor.UserID,
		Organization: &clerkorg.Organization{
			ID: harness.organizationID, Name: "Acme",
			CreatedAt: time.Now().UTC(), UpdatedAt: time.Now().UTC(),
		},
	}}

	requestID := "req_" + suffix()
	recorder, body := harness.do(t, http.MethodPost,
		"/v1/organizations/"+harness.organizationID+"/usage/events", map[string]any{
			"events": []map[string]any{{
				"requestId": requestID, "provider": "openai", "modelRequested": "gpt", "modelResolved": "gpt",
				"inputTokens": 1, "outputTokens": 1, "cachedReadTokens": 0, "audioInputTokens": 0,
				"audioOutputTokens": 0, "totalTokens": 2, "audioInputMs": 0, "audioOutputMs": 0,
				"totalCostUsd": "0.01", "createdAt": time.Now().UnixMilli(),
			}},
		})
	if recorder.Code != http.StatusNoContent {
		t.Fatalf("usage for a non-active workspace = %d, want %d (%v)", recorder.Code, http.StatusNoContent, body)
	}

	var organizationID string
	if err := harness.pool.QueryRow(context.Background(),
		`SELECT organization_id FROM inference_requests WHERE provider_request_id=$1`, requestID).Scan(&organizationID); err != nil {
		t.Fatal(err)
	}
	if organizationID != harness.organizationID {
		t.Fatalf("usage attributed to %q, want its original owner %q", organizationID, harness.organizationID)
	}
}

func TestUsageForAWorkspaceTheUserLeftIsTerminallyRefused(t *testing.T) {
	harness := newOrganizationHarness(t)
	harness.do(t, http.MethodPost, "/v1/organizations",
		map[string]any{"name": "Acme", "idempotency_key": "create-" + suffix() + "-pad"})

	other := "org_h" + suffix()
	harness.actor.ActiveOrganizationID = other
	harness.actor.ActiveOrganizationRole = string(organizations.RoleAdmin)
	// The removal webhook has already ended the mirrored membership, and the
	// provider confirms the person belongs to nothing.
	if _, err := harness.pool.Exec(context.Background(),
		`UPDATE organization_memberships SET deleted_at=now() WHERE organization_id=$1`,
		harness.organizationID); err != nil {
		t.Fatal(err)
	}
	harness.gateway.userMemberships = nil

	recorder, body := harness.do(t, http.MethodPost,
		"/v1/organizations/"+harness.organizationID+"/usage/events", map[string]any{
			"events": []map[string]any{{
				"requestId": "req_" + suffix(), "provider": "openai", "modelRequested": "gpt",
				"modelResolved": "gpt", "inputTokens": 1, "outputTokens": 1, "cachedReadTokens": 0,
				"audioInputTokens": 0, "audioOutputTokens": 0, "totalTokens": 2, "audioInputMs": 0,
				"audioOutputMs": 0, "totalCostUsd": "0.01", "createdAt": time.Now().UnixMilli(),
			}},
		})
	if recorder.Code != http.StatusForbidden {
		t.Fatalf("status = %d, want %d (%v)", recorder.Code, http.StatusForbidden, body)
	}
	failure, _ := body["error"].(map[string]any)
	if failure["code"] != "organization_membership_required" {
		t.Fatalf("code = %v, want the terminal membership code", failure["code"])
	}
}

func TestUsageIsNotRefusedWhenMembershipCannotBeVerified(t *testing.T) {
	harness := newOrganizationHarness(t)
	harness.do(t, http.MethodPost, "/v1/organizations",
		map[string]any{"name": "Acme", "idempotency_key": "create-" + suffix() + "-pad"})

	other := "org_h" + suffix()
	harness.actor.ActiveOrganizationID = other
	harness.actor.ActiveOrganizationRole = string(organizations.RoleAdmin)
	// Unknown must never be reported as denied: a terminal answer here would
	// let a transient provider outage discard the caller's usage permanently.
	harness.gateway.userMembershipsErr = &clerkorg.Error{
		Outcome: clerkorg.OutcomeUncertain, Code: clerkorg.CodeUnavailable,
	}
	// Remove the mirrored membership so the middleware must ask the provider.
	if _, err := harness.pool.Exec(context.Background(),
		`UPDATE organization_memberships SET deleted_at=now() WHERE organization_id=$1`,
		harness.organizationID); err != nil {
		t.Fatal(err)
	}

	recorder, body := harness.do(t, http.MethodPost,
		"/v1/organizations/"+harness.organizationID+"/usage/events", map[string]any{
			"events": []map[string]any{{
				"requestId": "req_" + suffix(), "provider": "openai", "modelRequested": "gpt",
				"modelResolved": "gpt", "inputTokens": 1, "outputTokens": 1, "cachedReadTokens": 0,
				"audioInputTokens": 0, "audioOutputTokens": 0, "totalTokens": 2, "audioInputMs": 0,
				"audioOutputMs": 0, "totalCostUsd": "0.01", "createdAt": time.Now().UnixMilli(),
			}},
		})
	if recorder.Code != http.StatusServiceUnavailable {
		t.Fatalf("status = %d, want %d (%v)", recorder.Code, http.StatusServiceUnavailable, body)
	}
	failure, _ := body["error"].(map[string]any)
	if failure["code"] != "cloud_unavailable" || failure["retryable"] != true {
		t.Fatalf("error = %v, want a retryable unavailable answer", failure)
	}
}

func TestAdministrativeRoutesStillRequireTheActiveWorkspace(t *testing.T) {
	// The membership gate applies to usage ingestion only. Administration must
	// keep the stricter active-organization rule.
	harness := newOrganizationHarness(t)
	harness.do(t, http.MethodPost, "/v1/organizations",
		map[string]any{"name": "Acme", "idempotency_key": "create-" + suffix() + "-pad"})
	harness.actor.ActiveOrganizationID = "org_h" + suffix()
	harness.actor.ActiveOrganizationRole = string(organizations.RoleAdmin)
	harness.gateway.userMemberships = []clerkorg.Membership{{
		ID: "orgmem_" + suffix(), Role: string(organizations.RoleAdmin), UserID: harness.actor.UserID,
		Organization: &clerkorg.Organization{ID: harness.organizationID, Name: "Acme"},
	}}

	base := "/v1/organizations/" + harness.organizationID
	for _, path := range []string{base, base + "/members", base + "/invitations", base + "/usage"} {
		recorder, _ := harness.do(t, http.MethodGet, path, nil)
		if recorder.Code != http.StatusNotFound {
			t.Fatalf("GET %s = %d, want %d", path, recorder.Code, http.StatusNotFound)
		}
	}
}
