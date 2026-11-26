package middleware

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/exec/api/internal/observability"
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

type stubMembership struct {
	member bool
	err    error
}

func (s stubMembership) IsMember(context.Context, string, string) (bool, error) {
	return s.member, s.err
}

func TestRequireOrganizationMembershipAttachesVerifiedScopeAndLogsRejections(t *testing.T) {
	var logBuf bytes.Buffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logBuf, nil)))
	t.Cleanup(func() { slog.SetDefault(prev) })

	for _, tc := range []struct {
		name       string
		auth       AuthContext
		requested  string
		membership stubMembership
		wantStatus int
		wantOrg    string
	}{
		{
			name:       "fast path matches active organization",
			auth:       AuthContext{UserID: "user_1", ActiveOrganizationID: "org_active"},
			requested:  "org_active",
			wantStatus: http.StatusNoContent,
			wantOrg:    "org_active",
		},
		{
			name:       "membership lookup updates scope to requested organization",
			auth:       AuthContext{UserID: "user_1", ActiveOrganizationID: "org_active"},
			requested:  "org_historical",
			membership: stubMembership{member: true},
			wantStatus: http.StatusNoContent,
			wantOrg:    "org_historical",
		},
		{
			name:       "non-member rejected and logged",
			auth:       AuthContext{UserID: "user_1", ActiveOrganizationID: "org_active"},
			requested:  "org_other",
			membership: stubMembership{member: false},
			wantStatus: http.StatusForbidden,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			logBuf.Reset()
			var gotUser, gotOrg string
			router := chi.NewRouter()
			router.Use(func(next http.Handler) http.Handler {
				return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					ctx := observability.WithScope(WithAuth(r.Context(), tc.auth), tc.auth.UserID, tc.auth.ActiveOrganizationID)
					next.ServeHTTP(w, r.WithContext(ctx))
				})
			})
			router.With(RequireOrganizationMembership(tc.membership)).Post("/v1/organizations/{organization_id}/usage/events", func(w http.ResponseWriter, r *http.Request) {
				gotUser, gotOrg = observability.ScopeFrom(r.Context())
				w.WriteHeader(http.StatusNoContent)
			})
			rec := httptest.NewRecorder()
			req := httptest.NewRequest(http.MethodPost, "/v1/organizations/"+tc.requested+"/usage/events", nil)
			req.Header.Set("Authorization", "Bearer secret-jwt-token")
			router.ServeHTTP(rec, req)
			if rec.Code != tc.wantStatus {
				t.Fatalf("status = %d, want %d", rec.Code, tc.wantStatus)
			}
			if tc.wantStatus == http.StatusNoContent {
				if gotUser != tc.auth.UserID || gotOrg != tc.wantOrg {
					t.Fatalf("scope = (%q, %q), want (%q, %q)", gotUser, gotOrg, tc.auth.UserID, tc.wantOrg)
				}
			} else {
				out := logBuf.String()
				if !strings.Contains(out, "organization access rejected") || !strings.Contains(out, "organization_membership_required") {
					t.Fatalf("expected rejection log, got: %s", out)
				}
				if strings.Contains(out, "secret-jwt-token") {
					t.Fatalf("credential leaked into rejection log: %s", out)
				}
			}
		})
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
