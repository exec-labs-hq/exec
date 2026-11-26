package middleware

import (
	"context"
	"log/slog"
	"net/http"

	"github.com/exec/api/internal/http/requestctx"
	"github.com/exec/api/internal/observability"
	"github.com/exec/api/internal/organizations"
	"github.com/go-chi/chi/v5"
)

type authContextKey struct{}

// AuthContext is the immutable authenticated request identity. Every field is
// derived from the cryptographically verified Clerk session token, never from
// request JSON, a header, or a stale database row.
type AuthContext struct {
	UserID                  string
	SessionID               string
	ActiveOrganizationID    string
	ActiveOrganizationSlug  string
	ActiveOrganizationRole  string
	OrganizationPermissions []string
}

// WithAuth attaches a verified authenticated context.
func WithAuth(ctx context.Context, auth AuthContext) context.Context {
	return context.WithValue(ctx, authContextKey{}, auth)
}

// Auth returns the verified authenticated context for a request.
func Auth(r *http.Request) (AuthContext, bool) {
	auth, ok := r.Context().Value(authContextKey{}).(AuthContext)
	return auth, ok && auth.UserID != ""
}

// RequireActiveOrganization gates organization-scoped routes.
//
// It enforces two independent conditions: the signed session must name an
// active organization, and the organization in the request path must be that
// exact organization. Without the path comparison, a valid token for one
// Workspace could be replayed against another Workspace's routes.
func RequireActiveOrganization(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		auth, ok := Auth(r)
		if !ok {
			rejectOrganization(w, r, http.StatusUnauthorized, "unauthorized", "Authentication is required.")
			return
		}
		if auth.ActiveOrganizationID == "" {
			rejectOrganization(w, r, http.StatusForbidden, "organization_required",
				"Choose a workspace to continue.")
			return
		}
		requested := chi.URLParam(r, "organization_id")
		if !organizations.ValidOrganizationID(requested) {
			rejectOrganization(w, r, http.StatusNotFound, "organization_not_found",
				"That workspace is unavailable.")
			return
		}
		if requested != auth.ActiveOrganizationID {
			// Deliberately 404, not 403: confirming that another organization
			// exists would leak membership information to a non-member.
			rejectOrganization(w, r, http.StatusNotFound, "organization_not_found",
				"That workspace is unavailable.")
			return
		}
		next.ServeHTTP(w, r)
	})
}

// OrganizationMembership answers whether a verified user currently belongs to
// an organization. Implemented by the organization service, which can fall back
// to exact provider state when the mirror has not caught up.
type OrganizationMembership interface {
	IsMember(ctx context.Context, organizationID, userID string) (bool, error)
}

// RequireOrganizationMembership gates routes that act on data a user owns
// inside an organization, rather than administering that organization.
//
// Usage ingestion is the motivating case. A usage event is stamped with the
// organization that was active when the work happened, and it may be
// synchronized long afterwards, including after the person switched Workspaces
// or went offline. Requiring the path organization to equal the currently
// active one would reject that legitimate, designed flow and destroy real
// usage, so the correct authorization here is membership.
//
// The signed active-organization claim is still the fast path and remains
// sufficient on its own. Anything else is proven against membership, and an
// unverifiable answer is a retryable failure rather than a terminal denial.
func RequireOrganizationMembership(memberships OrganizationMembership) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			auth, ok := Auth(r)
			if !ok {
				rejectOrganization(w, r, http.StatusUnauthorized, "unauthorized", "Authentication is required.")
				return
			}
			requested := chi.URLParam(r, "organization_id")
			if !organizations.ValidOrganizationID(requested) {
				rejectOrganization(w, r, http.StatusNotFound, "organization_not_found",
					"That workspace is unavailable.")
				return
			}
			if requested == auth.ActiveOrganizationID {
				// The signed token already proves membership of this
				// organization, so no lookup is needed.
				next.ServeHTTP(w, r.WithContext(observability.WithScope(r.Context(), auth.UserID, requested)))
				return
			}
			member, err := memberships.IsMember(r.Context(), requested, auth.UserID)
			if err != nil {
				slog.ErrorContext(r.Context(), "organization membership lookup failed", "error", err)
				// Unknown is not the same as denied. A terminal answer here
				// would let a transient outage discard the caller's data.
				rejectOrganization(w, r, http.StatusServiceUnavailable, "cloud_unavailable",
					"Couldn't reach your workspace. Try again.")
				return
			}
			if !member {
				// A distinct terminal code, so a client can retire work that
				// will never be accepted without also retiring work that failed
				// for a recoverable reason.
				rejectOrganization(w, r, http.StatusForbidden, "organization_membership_required",
					"You are no longer part of that workspace.")
				return
			}
			next.ServeHTTP(w, r.WithContext(observability.WithScope(r.Context(), auth.UserID, requested)))
		})
	}
}

// RequireCapability enforces one server-owned capability before the handler
// runs. Frontend visibility checks improve UX but never replace this.
func RequireCapability(capability organizations.Capability) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			auth, ok := Auth(r)
			if !ok {
				rejectOrganization(w, r, http.StatusUnauthorized, "unauthorized", "Authentication is required.")
				return
			}
			if !organizations.HasCapability(auth.ActiveOrganizationRole, capability) {
				rejectOrganization(w, r, http.StatusForbidden, "organization_forbidden",
					"You do not have access to that workspace action.")
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

func rejectOrganization(w http.ResponseWriter, r *http.Request, status int, code, message string) {
	slog.WarnContext(r.Context(), "organization access rejected", "code", code, "status", status)
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	if status == http.StatusUnauthorized {
		w.Header().Set("WWW-Authenticate", `Bearer error="invalid_token"`)
	}
	retryable := "false"
	if status >= http.StatusInternalServerError {
		retryable = "true"
	}
	w.WriteHeader(status)
	_, _ = w.Write([]byte(`{"error":{"code":"` + code + `","message":"` + message +
		`","request_id":"` + requestctx.ID(r.Context()) + `","retryable":` + retryable + `}}` + "\n"))
}
