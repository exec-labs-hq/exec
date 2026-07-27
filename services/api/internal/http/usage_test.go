package http

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/exec/api/internal/auth"
	"github.com/exec/api/internal/http/handlers"
)

func TestUsageRejectsInvalidThreadID(t *testing.T) {
	tokens := auth.NewAccessTokens(strings.Repeat("s", 32), 15*time.Minute)
	token, _, err := tokens.Issue(uuid.New(), uuid.New(), time.Now().Add(time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	router := NewRouter(Dependencies{Tokens: tokens, Usage: &handlers.Usage{}})
	req := httptest.NewRequest(http.MethodGet, "/v1/usage?thread_id=not-a-uuid", nil)
	req.Header.Set("Authorization", "Bearer "+token)
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
}
