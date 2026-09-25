package handlers

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	authmw "github.com/exec/api/internal/http/middleware"
)

func TestGoalPutRejectsRetiredPlanReference(t *testing.T) {
	req := httptest.NewRequest(http.MethodPut, "/v1/organizations/org_1/goals/goal_1", strings.NewReader(`{
		"canonicalRemote":"github.com/acme/exec",
		"repositoryOrigin":"remote",
		"projectName":"exec",
		"key":"EXE-1",
		"slug":"retire-plans",
		"title":"Retire Plans",
		"objective":"",
		"origin":"chat",
		"planId":"plan_1",
		"priority":"none",
		"version":1
	}`))
	req.Header.Set("Content-Type", "application/json")
	req = req.WithContext(authmw.WithAuth(req.Context(), authmw.AuthContext{
		UserID: "user_1", ActiveOrganizationID: "org_1",
	}))
	rec := httptest.NewRecorder()
	(&Goals{}).Put(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("retired planId status=%d body=%s", rec.Code, rec.Body.String())
	}
}
