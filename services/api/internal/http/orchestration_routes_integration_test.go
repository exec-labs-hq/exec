package http

import (
	"net/http"
	"reflect"
	"testing"
)

func candidate(harness string, model, effort *string) map[string]any {
	return map[string]any{"interfaceMode": "managed", "harnessId": harness, "modelId": model, "modelEffort": effort}
}

func strPtr(s string) *string { return &s }

func TestWorkerRoleRoutes(t *testing.T) {
	h := orchestrationHarness(t)
	base := "/v1/orchestration/builtin-role-routes"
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

	// Read-only built-in role rejects non-enforcing coding agents and leaves saved route intact.
	rec, body = h.do(t, http.MethodPut, base+"/builtin_reviewer",
		map[string]any{"candidates": []any{candidate("opencode", nil, nil)}})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("read-only built-in with opencode = %d %v, want 400", rec.Code, body)
	}

	// DELETE clears the user's saved override idempotently and rejects non-builtin IDs.
	rec, _ = h.do(t, http.MethodDelete, base+"/builtin_unknown", nil)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("delete unknown builtin = %d, want 400", rec.Code)
	}
	rec, _ = h.do(t, http.MethodDelete, base+"/builtin_designer", nil)
	if rec.Code != http.StatusNoContent {
		t.Fatalf("delete builtin_designer = %d, want 204", rec.Code)
	}
	rec, _ = h.do(t, http.MethodDelete, base+"/builtin_designer", nil)
	if rec.Code != http.StatusNoContent {
		t.Fatalf("repeat delete builtin_designer = %d, want idempotent 204", rec.Code)
	}
	rec, body = h.do(t, http.MethodGet, base, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("list after delete = %d %v", rec.Code, body)
	}
	if remaining, _ := body["routes"].([]any); len(remaining) != len(roles)-1 {
		t.Fatalf("remaining routes = %d, want %d", len(remaining), len(roles)-1)
	}

	// Another person starts with no overrides and cannot change or delete this person's.
	h.switchUser(t)
	rec, _ = h.do(t, http.MethodDelete, base+"/builtin_reviewer", nil)
	if rec.Code != http.StatusNoContent {
		t.Fatalf("other user delete builtin_reviewer = %d, want 204", rec.Code)
	}
	rec, body = h.do(t, http.MethodGet, base, nil)
	if others, _ := body["routes"].([]any); rec.Code != http.StatusOK || len(others) != 0 {
		t.Fatalf("another user's routes = %d %v, want none", rec.Code, body)
	}
}
