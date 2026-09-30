package http

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/exec/api/internal/http/handlers"
)

func TestUsageRejectsInvalidThreadID(t *testing.T) {
	router := NewRouter(Dependencies{Authenticate: testAuthentication, Usage: &handlers.Usage{}})
	req := httptest.NewRequest(http.MethodGet, "/v1/usage?thread_id=not-a-uuid", nil)
	authorizeTestRequest(req)
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
}

func TestUsageRecordRejectsInvalidEventsBeforeRepositoryAccess(t *testing.T) {
	router := NewRouter(Dependencies{Authenticate: testAuthentication, Usage: &handlers.Usage{}})
	for _, body := range []string{
		`{"events":[]}`,
		`{"events":[{"requestId":"request-1","provider":"openai","totalCostUsd":"-1","createdAt":1}]}`,
		`{"events":[{"requestId":"request-1","provider":"openai","totalCostUsd":"0","createdAt":1}],"unknown":true}`,
		`{"events":[{"requestId":"request-1","provider":"openai","totalCostUsd":"0","createdAt":9223372036854775807}]}`,
		`{"events":[{"requestId":"valid","provider":"openai","totalCostUsd":"0","createdAt":1},` +
			`{"requestId":"invalid","provider":"openai","totalCostUsd":"0","createdAt":9223372036854775807}]}`,
	} {
		req := httptest.NewRequest(http.MethodPost, "/v1/usage/events", strings.NewReader(body))
		authorizeTestRequest(req)
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
		}
	}
}
