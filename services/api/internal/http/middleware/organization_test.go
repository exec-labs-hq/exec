package middleware

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/exec/api/internal/organizations"
	"github.com/go-chi/chi/v5"
)

// scopedRouter mirrors the production mounting so path matching, capability
// checks, and their ordering are exercised together.
func scopedRouter(t *testing.T, auth AuthContext, required organizations.Capability) http.Handler {
	t.Helper()
	router := chi.NewRouter()
	router.Route("/v1/organizations/{organization_id}", func(scoped chi.Router) {
		scoped.Use(func(next http.Handler) http.Handler {
			return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				next.ServeHTTP(w, r.WithContext(WithAuth(r.Context(), auth)))
			})
		})
		scoped.Use(RequireActiveOrganization)
		scoped.With(RequireCapability(required)).Get("/members", func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(http.StatusNoContent)
		})
	})
	return router
}

func TestScopedRouteRejectsATokenForADifferentOrganization(t *testing.T) {
	t.Parallel()
	auth := AuthContext{UserID: "user_1", ActiveOrganizationID: "org_acme", ActiveOrganizationRole: "org:admin"}
	router := scopedRouter(t, auth, organizations.CapabilityMembersRead)

	recorder := httptest.NewRecorder()
	router.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/v1/organizations/org_sideproject/members", nil))

	// 404, not 403: confirming another organization exists would leak
	// membership information to a non-member.
	if recorder.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want %d", recorder.Code, http.StatusNotFound)
	}
	assertSafeErrorCode(t, recorder, "organization_not_found")
}

func TestScopedRouteRequiresAnActiveOrganizationClaim(t *testing.T) {
	t.Parallel()
	auth := AuthContext{UserID: "user_1", ActiveOrganizationRole: "org:admin"}
	router := scopedRouter(t, auth, organizations.CapabilityMembersRead)

	recorder := httptest.NewRecorder()
	router.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/v1/organizations/org_acme/members", nil))

	if recorder.Code != http.StatusForbidden {
		t.Fatalf("status = %d, want %d", recorder.Code, http.StatusForbidden)
	}
	assertSafeErrorCode(t, recorder, "organization_required")
}

func TestScopedRouteRejectsMalformedOrganizationPaths(t *testing.T) {
	t.Parallel()
	auth := AuthContext{UserID: "user_1", ActiveOrganizationID: "org_acme", ActiveOrganizationRole: "org:admin"}
	router := scopedRouter(t, auth, organizations.CapabilityMembersRead)

	for _, path := range []string{"/v1/organizations/not-an-org/members", "/v1/organizations/org_/members"} {
		recorder := httptest.NewRecorder()
		router.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, path, nil))
		if recorder.Code != http.StatusNotFound {
			t.Fatalf("path %q status = %d, want %d", path, recorder.Code, http.StatusNotFound)
		}
	}
}

func TestCapabilityGateDeniesMembersAdministrativeActions(t *testing.T) {
	t.Parallel()
	member := AuthContext{UserID: "user_1", ActiveOrganizationID: "org_acme", ActiveOrganizationRole: "org:member"}
	router := scopedRouter(t, member, organizations.CapabilityMembersManage)

	recorder := httptest.NewRecorder()
	router.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/v1/organizations/org_acme/members", nil))

	if recorder.Code != http.StatusForbidden {
		t.Fatalf("status = %d, want %d", recorder.Code, http.StatusForbidden)
	}
	assertSafeErrorCode(t, recorder, "organization_forbidden")
}

func TestCapabilityGateAllowsMembersTheMemberDirectory(t *testing.T) {
	t.Parallel()
	member := AuthContext{UserID: "user_1", ActiveOrganizationID: "org_acme", ActiveOrganizationRole: "org:member"}
	router := scopedRouter(t, member, organizations.CapabilityMembersRead)

	recorder := httptest.NewRecorder()
	router.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/v1/organizations/org_acme/members", nil))

	if recorder.Code != http.StatusNoContent {
		t.Fatalf("status = %d, want %d", recorder.Code, http.StatusNoContent)
	}
}

func TestAuthContextCarriesOnlyVerifiedSessionFields(t *testing.T) {
	t.Parallel()
	request := httptest.NewRequest(http.MethodGet, "/v1/organizations", nil)
	if _, ok := Auth(request); ok {
		t.Fatal("an unauthenticated request must not resolve an actor")
	}
	request = request.WithContext(WithClerkUserID(request.Context(), "user_1"))
	auth, ok := Auth(request)
	if !ok || auth.UserID != "user_1" || auth.ActiveOrganizationID != "" {
		t.Fatalf("auth = %#v ok=%v", auth, ok)
	}
	if userID, ok := ClerkUserID(request); !ok || userID != "user_1" {
		t.Fatalf("ClerkUserID = %q ok=%v", userID, ok)
	}
}

func assertSafeErrorCode(t *testing.T, recorder *httptest.ResponseRecorder, want string) {
	t.Helper()
	var body struct {
		Error struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
	}
	if err := json.Unmarshal(recorder.Body.Bytes(), &body); err != nil {
		t.Fatalf("response is not JSON: %s", recorder.Body.String())
	}
	if body.Error.Code != want {
		t.Fatalf("code = %q, want %q", body.Error.Code, want)
	}
	if body.Error.Message == "" {
		t.Fatal("error message must carry reviewed product copy")
	}
}
