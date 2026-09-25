package http

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestRetiredPlanRoutesAreNotMounted(t *testing.T) {
	router := NewRouter(Dependencies{Authenticate: testAuthentication})
	for _, method := range []string{http.MethodGet, http.MethodPost, http.MethodPatch} {
		req := httptest.NewRequest(method, "/v1/organizations/org_test/plans", nil)
		authorizeTestRequest(req)
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		if rec.Code != http.StatusNotFound {
			t.Fatalf("%s retired Plan route status=%d body=%s", method, rec.Code, rec.Body.String())
		}
	}
}
