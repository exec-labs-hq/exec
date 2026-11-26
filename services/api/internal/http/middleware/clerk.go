package middleware

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"log/slog"
	"net/http"
	"strings"

	"github.com/clerk/clerk-sdk-go/v2"
	clerkhttp "github.com/clerk/clerk-sdk-go/v2/http"
	"github.com/exec/api/internal/http/requestctx"
	"github.com/exec/api/internal/observability"
)

type ClerkUserMirror interface {
	UpsertFromClaims(context.Context, string) error
}

// ClerkUserID returns the verified Clerk subject attached by Clerk middleware.
func ClerkUserID(r *http.Request) (string, bool) {
	auth, ok := Auth(r)
	return auth.UserID, ok
}

// WithClerkUserID attaches an already-verified Clerk subject to a context.
// Authentication middleware and focused handler tests share this seam.
func WithClerkUserID(ctx context.Context, userID string) context.Context {
	return observability.WithScope(WithAuth(ctx, AuthContext{UserID: userID}), userID, "")
}

// RequireClerkFor restricts non-empty Clerk azp claims to the configured app
// origins and ensures every verified subject has a local FK target.
func RequireClerkFor(authorizedParties []string, mirror ClerkUserMirror) func(http.Handler) http.Handler {
	options := make([]clerkhttp.AuthorizationOption, 0, 1)
	if len(authorizedParties) > 0 {
		options = append(options, clerkhttp.AuthorizedPartyMatches(authorizedParties...))
	}
	return requireClerkWithMirror(mirror, options...)
}

func requireClerk(options ...clerkhttp.AuthorizationOption) func(http.Handler) http.Handler {
	return requireClerkWithMirror(nil, options...)
}

func requireClerkWithMirror(mirror ClerkUserMirror, options ...clerkhttp.AuthorizationOption) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		failure := clerkhttp.AuthorizationFailureHandler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			reject(w, r, "invalid_token")
		}))
		configured := append(append([]clerkhttp.AuthorizationOption{}, options...), failure)
		return clerkhttp.WithHeaderAuthorization(configured...)(withVerifiedClerkClaims(mirror, next))
	}
}

func withVerifiedClerkClaims(mirror ClerkUserMirror, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		claims, ok := clerk.SessionClaimsFromContext(r.Context())
		if !ok || claims == nil || claims.Subject == "" {
			reject(w, r, "invalid_token")
			return
		}
		if mirror != nil {
			if err := mirror.UpsertFromClaims(r.Context(), claims.Subject); err != nil {
				// The verified session remains authoritative. Webhooks will retry the
				// profile update, so a transient mirror failure must not become an
				// authentication outage.
				slog.WarnContext(r.Context(), "authenticated user mirror upsert failed", "error", err)
			}
		}
		// Organization context comes from the signed token only. A client-supplied
		// organization or role is never trusted for authorization.
		activeOrgID := claims.ActiveOrganizationID
		activeOrgSlug := claims.ActiveOrganizationSlug
		activeOrgRole := claims.ActiveOrganizationRole
		if activeOrgID == "" {
			if v2ID, v2Role, v2Slug := extractClerkV2Org(r.Header.Get("Authorization")); v2ID != "" {
				activeOrgID = v2ID
				if activeOrgRole == "" {
					activeOrgRole = v2Role
				}
				if activeOrgSlug == "" {
					activeOrgSlug = v2Slug
				}
			}
		}
		activeOrgRole = canonicalizeRole(activeOrgRole)

		auth := AuthContext{
			UserID:                  claims.Subject,
			SessionID:               claims.SessionID,
			ActiveOrganizationID:    activeOrgID,
			ActiveOrganizationSlug:  activeOrgSlug,
			ActiveOrganizationRole:  activeOrgRole,
			OrganizationPermissions: claims.ActiveOrganizationPermissions,
		}
		ctx := observability.WithScope(WithAuth(r.Context(), auth), auth.UserID, auth.ActiveOrganizationID)
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

type clerkV2Claims struct {
	Org *struct {
		ID   string `json:"id"`
		Role string `json:"rol"`
		Slug string `json:"slg"`
	} `json:"o"`
}

func extractClerkV2Org(authHeader string) (id, role, slug string) {
	parts := strings.SplitN(authHeader, " ", 2)
	if len(parts) != 2 || !strings.EqualFold(parts[0], "bearer") {
		return "", "", ""
	}
	jwtParts := strings.Split(parts[1], ".")
	if len(jwtParts) != 3 || jwtParts[1] == "" {
		return "", "", ""
	}
	decoded, err := base64.RawURLEncoding.DecodeString(jwtParts[1])
	if err != nil {
		decoded, err = base64.URLEncoding.DecodeString(jwtParts[1])
		if err != nil {
			return "", "", ""
		}
	}
	var claims clerkV2Claims
	if err := json.Unmarshal(decoded, &claims); err != nil || claims.Org == nil {
		return "", "", ""
	}
	return claims.Org.ID, claims.Org.Role, claims.Org.Slug
}

func canonicalizeRole(role string) string {
	switch role {
	case "admin", "org:admin":
		return "org:admin"
	case "member", "org:member":
		return "org:member"
	default:
		return role
	}
}

func reject(w http.ResponseWriter, r *http.Request, code string) {
	// Never log the credential itself, only the classification.
	slog.WarnContext(r.Context(), "authentication rejected", "reason", code, "has_authorization", r.Header.Get("Authorization") != "")
	w.Header().Set("WWW-Authenticate", `Bearer error="invalid_token"`)
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusUnauthorized)
	_, _ = w.Write([]byte(`{"error":{"code":"` + code + `","message":"Authentication is required.","request_id":"` + requestctx.ID(r.Context()) + `"}}` + "\n"))
}
