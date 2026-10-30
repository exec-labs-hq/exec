package http

import (
	"context"
	"net/http"
	"os"
	"reflect"
	"testing"

	"github.com/exec/api/internal/http/handlers"
	authmw "github.com/exec/api/internal/http/middleware"
	"github.com/exec/api/internal/orchestration"
	"github.com/exec/api/internal/organizations"
)

func orchestrationHarness(t *testing.T) *organizationHarness {
	t.Helper()
	if os.Getenv("EXEC_TEST_DATABASE_URL") == "" && os.Getenv("CI") != "" {
		t.Fatal("EXEC_TEST_DATABASE_URL must be set in CI")
	}
	h := newOrganizationHarness(t) // skips only when absent outside CI
	ctx := context.Background()
	if _, err := h.pool.Exec(ctx, `INSERT INTO users(id) VALUES($1)`, h.actor.UserID); err != nil {
		t.Fatal(err)
	}
	if _, err := h.pool.Exec(ctx, `INSERT INTO organizations(id, name) VALUES($1, 'Roles')`, h.organizationID); err != nil {
		t.Fatal(err)
	}
	h.activate(organizations.RoleAdmin)
	service := orchestration.NewService(orchestration.NewRepository(h.pool))
	h.router = NewRouter(Dependencies{
		Authenticate: func(next http.Handler) http.Handler {
			return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				next.ServeHTTP(w, r.WithContext(authmw.WithAuth(r.Context(), h.actor)))
			})
		},
		Orchestration: &handlers.Orchestration{Service: service},
	})
	return h
}

func candidate(harness string, model, effort *string) map[string]any {
	return map[string]any{"interfaceMode": "managed", "harnessId": harness, "modelId": model, "modelEffort": effort}
}

func strPtr(s string) *string { return &s }

func TestWorkerRoleRoutes(t *testing.T) {
	h := orchestrationHarness(t)
	base := "/v1/organizations/" + h.organizationID + "/orchestration/builtin-role-routes"
	roles := []string{
		"builtin_planner", "builtin_implementer", "builtin_reviewer", "builtin_investigator",
		"builtin_writer", "builtin_analyst", "builtin_designer", "builtin_verifier",
	}
	pi := candidate("pi", strPtr("anthropic/claude-haiku-4-5"), strPtr("medium"))

	for _, role := range roles {
		t.Run(role, func(t *testing.T) {
			rec, body := h.do(t, http.MethodPut, base+"/"+role, map[string]any{"candidates": []any{pi}})
			if rec.Code != http.StatusOK || body["roleId"] != role {
				t.Fatalf("save pi = %d %v", rec.Code, body)
			}
			codex := candidate("codex", strPtr("gpt-5"), strPtr("high"))
			rec, body = h.do(t, http.MethodPut, base+"/"+role, map[string]any{"candidates": []any{codex}})
			if rec.Code != http.StatusOK || body["roleId"] != role {
				t.Fatalf("change to codex = %d %v", rec.Code, body)
			}
		})
	}

	// A primary plus a different fallback persists in order.
	primary := candidate("codex", strPtr("gpt-5"), strPtr("high"))
	fallback := candidate("pi", strPtr("anthropic/claude-haiku-4-5"), strPtr("medium"))
	rec, body := h.do(t, http.MethodPut, base+"/builtin_designer", map[string]any{"candidates": []any{primary, fallback}})
	if rec.Code != http.StatusOK {
		t.Fatalf("save two candidates = %d %v", rec.Code, body)
	}
	savedDesigner := body

	rec, body = h.do(t, http.MethodGet, base, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("list = %d %v", rec.Code, body)
	}
	listed, _ := body["routes"].([]any)
	if len(listed) != len(roles) {
		t.Fatalf("listed %d routes, want %d: %v", len(listed), len(roles), body)
	}
	for _, raw := range listed {
		route, _ := raw.(map[string]any)
		candidates, _ := route["candidates"].([]any)
		want := []any{map[string]any{"position": float64(0), "interfaceMode": "managed", "harnessId": "codex", "modelId": "gpt-5", "modelEffort": "high"}}
		if route["roleId"] == "builtin_designer" {
			want = append(want, map[string]any{"position": float64(1), "interfaceMode": "managed", "harnessId": "pi", "modelId": "anthropic/claude-haiku-4-5", "modelEffort": "medium"})
		}
		if !reflect.DeepEqual(candidates, want) {
			t.Fatalf("%v candidates = %v, want %v", route["roleId"], candidates, want)
		}
	}

	// Default model (null) with an effort is rejected and leaves the route untouched.
	rec, body = h.do(t, http.MethodPut, base+"/builtin_designer",
		map[string]any{"candidates": []any{candidate("pi", nil, strPtr("medium"))}})
	apiErr, _ := body["error"].(map[string]any)
	if rec.Code != http.StatusBadRequest || apiErr["message"] != "Choose an effort offered by the selected model." {
		t.Fatalf("null model + effort = %d %v", rec.Code, body)
	}
	rec, body = h.do(t, http.MethodGet, base, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("list after invalid save = %d %v", rec.Code, body)
	}
	foundDesigner := false
	for _, raw := range body["routes"].([]any) {
		route, _ := raw.(map[string]any)
		if route["roleId"] == "builtin_designer" {
			foundDesigner = true
			if !reflect.DeepEqual(route, savedDesigner) {
				t.Fatalf("invalid save changed the route: %v, want %v", route, savedDesigner)
			}
		}
	}
	if !foundDesigner {
		t.Fatal("invalid save removed the designer route")
	}

	rec, _ = h.do(t, http.MethodPut, base+"/builtin_unknown", map[string]any{"candidates": []any{pi}})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("unknown role = %d, want 400", rec.Code)
	}

	other := "/v1/organizations/org_x" + suffix() + "/orchestration/builtin-role-routes/builtin_designer"
	rec, _ = h.do(t, http.MethodPut, other, map[string]any{"candidates": []any{pi}})
	if rec.Code != http.StatusNotFound {
		t.Fatalf("cross-org = %d, want 404", rec.Code)
	}
}
