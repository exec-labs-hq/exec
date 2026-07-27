package middleware

import (
	"context"
	"github.com/exec/api/internal/auth"
	"net/http"
	"strings"
)

type principalKey struct{}

func Principal(r *http.Request) (auth.Principal, bool) {
	p, ok := r.Context().Value(principalKey{}).(auth.Principal)
	return p, ok
}
func Bearer(tokens *auth.AccessTokens) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			h := r.Header.Get("Authorization")
			if len(h) > 4096 || !strings.HasPrefix(h, "Bearer ") {
				reject(w, "invalid_token")
				return
			}
			p, e := tokens.Verify(strings.TrimPrefix(h, "Bearer "))
			if e != nil {
				if e == auth.ErrTokenExpired {
					reject(w, "token_expired")
				} else {
					reject(w, "invalid_token")
				}
				return
			}
			next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), principalKey{}, p)))
		})
	}
}
func reject(w http.ResponseWriter, code string) {
	w.Header().Set("WWW-Authenticate", `Bearer error="invalid_token"`)
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusUnauthorized)
	_, _ = w.Write([]byte(`{"error":{"code":"` + code + `","message":"Authentication is required.","request_id":"` + w.Header().Get("X-Request-ID") + `"}}` + "\n"))
}
