package middleware

import (
	"context"
	"net/http"
)

type authContextKey struct{}

// AuthContext is the immutable authenticated request identity. Every field is
// derived from the cryptographically verified Clerk session token, never from
// request JSON, a header, or a stale database row.
type AuthContext struct {
	UserID    string
	SessionID string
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
