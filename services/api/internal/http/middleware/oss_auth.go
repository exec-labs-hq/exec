package middleware

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"reflect"
	"strings"
	"sync"
	"sync/atomic"

	"github.com/exec/api/internal/http/requestctx"
	"github.com/exec/api/internal/observability"
)

const (
	// OSSUserID is the canonical local principal in Open-Source Mode.
	// It conforms to the users_id_check constraint (^user_[A-Za-z0-9]+$).
	OSSUserID = "user_osslocal"
	// OSSSessionID identifies the local OSS session in request auth context.
	OSSSessionID = "sess_osslocal"
)

// OSSTokenVerifier checks a presented bearer token against the per-user local secret.
type OSSTokenVerifier interface {
	Verify(presented string) bool
}

// RequireOSSUser authenticates local requests in Open-Source Mode as OSSUserID.
// Every request must come from a loopback peer, name a loopback Host (which defeats DNS rebinding),
// and carry "Authorization: Bearer <per-user secret>". It also ensures the local FK row in users
// exists once (retrying on transient DB errors).
func RequireOSSUser(mirror ClerkUserMirror, tokens OSSTokenVerifier) func(http.Handler) http.Handler {
	if isNilMirror(mirror) {
		mirror = nil
	}
	var (
		mu     sync.Mutex
		seeded atomic.Bool
	)
	ensureLocalUser := func(ctx context.Context) bool {
		if mirror == nil || seeded.Load() {
			return true
		}
		mu.Lock()
		defer mu.Unlock()
		if seeded.Load() {
			return true
		}
		if err := mirror.UpsertFromClaims(ctx, OSSUserID); err != nil {
			slog.WarnContext(ctx, "oss local user mirror upsert failed", "reason", "database_unavailable")
			return false
		}
		seeded.Store(true)
		return true
	}

	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if !IsLoopbackRemote(r.RemoteAddr) {
				rejectOSSNonLoopback(w, r, "non_loopback")
				return
			}
			if !IsLoopbackHost(r.Host) {
				rejectOSSNonLoopback(w, r, "non_loopback_host")
				return
			}
			if tokens == nil || !validOSSAuthorization(r.Header.Get("Authorization"), tokens) {
				reject(w, r, "invalid_token")
				return
			}
			if !ensureLocalUser(r.Context()) {
				writeOSSAuthError(w, r, http.StatusServiceUnavailable, "database_unavailable",
					"Exec could not reach its database. Try again shortly.", true)
				return
			}
			auth := AuthContext{UserID: OSSUserID, SessionID: OSSSessionID}
			ctx := observability.WithScope(WithAuth(r.Context(), auth), auth.UserID)
			next.ServeHTTP(w, r.WithContext(ctx))
		})
	}
}

func validOSSAuthorization(raw string, tokens OSSTokenVerifier) bool {
	scheme, rest, ok := strings.Cut(strings.TrimSpace(raw), " ")
	if !ok || !strings.EqualFold(scheme, "bearer") {
		return false
	}
	return tokens.Verify(strings.TrimSpace(rest))
}

func isNilMirror(mirror ClerkUserMirror) bool {
	if mirror == nil {
		return true
	}
	v := reflect.ValueOf(mirror)
	return v.Kind() == reflect.Pointer && v.IsNil()
}

func rejectOSSNonLoopback(w http.ResponseWriter, r *http.Request, reason string) {
	slog.WarnContext(r.Context(), "oss authentication rejected", "reason", reason)
	writeOSSAuthError(w, r, http.StatusForbidden, "forbidden", "OSS mode accepts loopback requests only.", false)
}

func writeOSSAuthError(w http.ResponseWriter, r *http.Request, status int, code, message string, retryable bool) {
	reqID := requestctx.ID(r.Context())
	if reqID == "" {
		reqID = w.Header().Get("X-Request-ID")
	}
	var body struct {
		Error struct {
			Code      string `json:"code"`
			Message   string `json:"message"`
			RequestID string `json:"request_id,omitempty"`
			Retryable bool   `json:"retryable"`
		} `json:"error"`
	}
	body.Error.Code = code
	body.Error.Message = message
	body.Error.RequestID = reqID
	body.Error.Retryable = retryable
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}
