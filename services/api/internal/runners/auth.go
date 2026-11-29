package runners

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strings"

	authmw "github.com/exec/api/internal/http/middleware"
	"github.com/exec/api/internal/http/requestctx"
	"github.com/exec/api/internal/observability"
)

// LeaseVerifier validates a raw exec_rl_... bearer token against active enrollments.
type LeaseVerifier interface {
	VerifyLease(ctx context.Context, rawToken string) (Lease, error)
}

// ExtractLeaseBearer returns the raw exec_rl_... token if Authorization carries a runner lease bearer.
func ExtractLeaseBearer(authHeader string) (string, bool) {
	scheme, rest, ok := strings.Cut(strings.TrimSpace(authHeader), " ")
	if !ok || !strings.EqualFold(scheme, "bearer") {
		return "", false
	}
	token := strings.TrimSpace(rest)
	if !strings.HasPrefix(token, LeaseTokenPrefix) {
		return "", false
	}
	return token, true
}

// AuthenticateInferenceOrClerk authenticates short-lived runner lease tokens (exec_rl_...)
// for inference and media endpoints, delegating all other requests to Clerk authentication.
func AuthenticateInferenceOrClerk(
	clerkMw func(http.Handler) http.Handler,
	runnerVerifier LeaseVerifier,
) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		var clerkChain http.Handler
		if clerkMw != nil {
			clerkChain = clerkMw(next)
		}
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			token, isRunnerLease := ExtractLeaseBearer(r.Header.Get("Authorization"))
			if !isRunnerLease {
				if clerkChain == nil {
					slog.WarnContext(r.Context(), "inference authentication rejected", "reason", "auth_not_configured")
					writeUnauthorized(w, r, "invalid_token")
					return
				}
				clerkChain.ServeHTTP(w, r)
				return
			}
			if runnerVerifier == nil {
				slog.WarnContext(r.Context(), "runner lease rejected", "reason", "verifier_unavailable")
				writeUnauthorized(w, r, "invalid_token")
				return
			}
			lease, err := runnerVerifier.VerifyLease(r.Context(), token)
			if err != nil {
				if errors.Is(err, ErrUnauthorized) {
					slog.WarnContext(r.Context(), "runner lease rejected", "reason", "invalid_token")
					writeUnauthorized(w, r, "invalid_token")
					return
				}
				slog.ErrorContext(r.Context(), "runner lease verification failed", "error", err)
				writeRunnerError(w, r, http.StatusServiceUnavailable, "unavailable", "Authentication is temporarily unavailable.", true)
				return
			}
			auth := authmw.AuthContext{
				UserID:               lease.UserID,
				ActiveOrganizationID: lease.OrganizationID,
			}
			ctx := authmw.WithAuth(r.Context(), auth)
			ctx = requestctx.WithScope(ctx, lease.UserID, lease.OrganizationID)
			ctx = observability.WithScope(ctx, lease.UserID, lease.OrganizationID)
			next.ServeHTTP(w, r.WithContext(ctx))
		})
	}
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeUnauthorized(w http.ResponseWriter, r *http.Request, code string) {
	w.Header().Set("WWW-Authenticate", `Bearer error="invalid_token"`)
	writeRunnerError(w, r, http.StatusUnauthorized, code, "Authentication is required.", false)
}

func writeRunnerError(w http.ResponseWriter, r *http.Request, status int, code, msg string, retryable bool) {
	reqID := requestctx.ID(r.Context())
	if reqID == "" {
		reqID = w.Header().Get("X-Request-ID")
	}
	body := map[string]any{
		"code":       code,
		"message":    msg,
		"request_id": reqID,
		"retryable":  retryable,
	}
	if retryable {
		body["action"] = map[string]any{"kind": "retry", "label": "Try again"}
	}
	writeJSON(w, status, map[string]any{"error": body})
}
