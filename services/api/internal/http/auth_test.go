package http

import (
	"net/http"
	"strings"

	authmw "github.com/exec/api/internal/http/middleware"
)

const testClerkUserID = "user_test123"

func testAuthentication(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer test-clerk-token" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		ctx := authmw.WithClerkUserID(r.Context(), testClerkUserID)
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

func authorizeTestRequest(r *http.Request) {
	r.Header.Set("Authorization", "Bearer "+strings.TrimSpace("test-clerk-token"))
}
