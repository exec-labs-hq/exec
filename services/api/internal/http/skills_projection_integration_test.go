package http

import (
	"net/http"
	"strings"
	"testing"

	"github.com/exec/api/internal/organizations"
)

// REV-030: list and poll paths can omit skill bodies while the default response, which every
// installed client reads, keeps them.
func TestSkillsProjectionAndDetail(t *testing.T) {
	h := orchestrationHarness(t)
	base := "/v1/organizations/" + h.organizationID + "/orchestration/skills"
	longBody := "# Review\n" + "Check every changed file before approving."

	rec, saved := h.do(t, http.MethodPost, base, map[string]any{"name": "Reviewer", "body": longBody})
	if rec.Code != http.StatusOK {
		t.Fatalf("save = %d %v", rec.Code, saved)
	}
	id, _ := saved["id"].(string)

	rec, body := h.do(t, http.MethodGet, base, nil)
	full, _ := body["skills"].([]any)
	if rec.Code != http.StatusOK || len(full) != 1 || full[0].(map[string]any)["body"] != longBody {
		t.Fatalf("default list must keep bodies for installed clients: %d %v", rec.Code, body)
	}

	rec, body = h.do(t, http.MethodGet, base+"?projection=summary", nil)
	summary, _ := body["skills"].([]any)
	if rec.Code != http.StatusOK || len(summary) != 1 {
		t.Fatalf("summary list = %d %v", rec.Code, body)
	}
	row := summary[0].(map[string]any)
	if _, has := row["body"]; has {
		t.Fatalf("summary must not carry a body: %v", row)
	}
	if row["preview"] != longBody {
		t.Fatalf("a short body is its own preview: %v", row)
	}
	for _, key := range []string{"id", "name", "slug", "createdAt", "updatedAt"} {
		if row[key] == nil {
			t.Fatalf("summary is missing %s: %v", key, row)
		}
	}

	rec, detail := h.do(t, http.MethodGet, base+"/"+id, nil)
	if rec.Code != http.StatusOK || detail["body"] != longBody || detail["id"] != id {
		t.Fatalf("detail = %d %v", rec.Code, detail)
	}

	rec, _ = h.do(t, http.MethodGet, base+"?projection=everything", nil)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("unknown projection = %d, want 400", rec.Code)
	}
	rec, _ = h.do(t, http.MethodGet, base+"/skill_missing", nil)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("missing skill = %d, want 404", rec.Code)
	}
}

func TestSkillSummaryPreviewIsBoundedAndSkipsLeadingBlankSpace(t *testing.T) {
	h := orchestrationHarness(t)
	base := "/v1/organizations/" + h.organizationID + "/orchestration/skills"
	body := "\n  \t\n" + "First real line\n" + strings.Repeat("x", 4000)
	if rec, saved := h.do(t, http.MethodPost, base, map[string]any{"name": "Long", "body": body}); rec.Code != http.StatusOK {
		t.Fatalf("save = %d %v", rec.Code, saved)
	}
	_, list := h.do(t, http.MethodGet, base+"?projection=summary", nil)
	preview, _ := list["skills"].([]any)[0].(map[string]any)["preview"].(string)
	if !strings.HasPrefix(preview, "First real line\n") || len([]rune(preview)) != 512 {
		t.Fatalf("preview = %d runes %q", len([]rune(preview)), preview[:20])
	}
}

func TestSkillDetailIsOrganizationScoped(t *testing.T) {
	h := orchestrationHarness(t)
	base := "/v1/organizations/" + h.organizationID + "/orchestration/skills"
	_, saved := h.do(t, http.MethodPost, base, map[string]any{"name": "Private", "body": "secret steps"})
	id, _ := saved["id"].(string)

	// Another organization's path is refused before the handler runs.
	other := "/v1/organizations/org_x" + suffix() + "/orchestration/skills/" + id
	if rec, _ := h.do(t, http.MethodGet, other, nil); rec.Code != http.StatusNotFound {
		t.Fatalf("cross-organization detail = %d, want 404", rec.Code)
	}

	// A plain member may read, because skills are shared team state.
	h.activate(organizations.RoleMember)
	rec, detail := h.do(t, http.MethodGet, base+"/"+id, nil)
	if rec.Code != http.StatusOK || detail["body"] != "secret steps" {
		t.Fatalf("member detail = %d %v", rec.Code, detail)
	}
}

// The whole path the desktop takes with the summary view on: list the summaries, open one by id,
// save the edit, and see the list and the detail agree on the new text. Then delete it.
func TestSkillSummaryOpenEditSaveDeleteRoundTrip(t *testing.T) {
	h := orchestrationHarness(t)
	base := "/v1/organizations/" + h.organizationID + "/orchestration/skills"
	_, saved := h.do(t, http.MethodPost, base, map[string]any{"name": "Triage", "body": "first draft"})
	id, _ := saved["id"].(string)

	_, list := h.do(t, http.MethodGet, base+"?projection=summary", nil)
	if row := list["skills"].([]any)[0].(map[string]any); row["id"] != id || row["preview"] != "first draft" {
		t.Fatalf("summary row = %v", row)
	}

	_, opened := h.do(t, http.MethodGet, base+"/"+id, nil)
	if opened["body"] != "first draft" {
		t.Fatalf("opened body = %v", opened["body"])
	}

	rec, edited := h.do(t, http.MethodPost, base, map[string]any{"id": id, "name": "Triage", "body": "second draft"})
	if rec.Code != http.StatusOK || edited["id"] != id {
		t.Fatalf("edit = %d %v", rec.Code, edited)
	}
	_, list = h.do(t, http.MethodGet, base+"?projection=summary", nil)
	rows := list["skills"].([]any)
	if len(rows) != 1 || rows[0].(map[string]any)["preview"] != "second draft" {
		t.Fatalf("an edit must update the same skill, not add one: %v", rows)
	}
	_, opened = h.do(t, http.MethodGet, base+"/"+id, nil)
	if opened["body"] != "second draft" {
		t.Fatalf("reopened body = %v", opened["body"])
	}

	if rec, _ := h.do(t, http.MethodDelete, base+"/"+id, nil); rec.Code >= 300 {
		t.Fatalf("delete = %d", rec.Code)
	}
	if rec, _ := h.do(t, http.MethodGet, base+"/"+id, nil); rec.Code != http.StatusNotFound {
		t.Fatalf("a deleted skill must 404, got %d", rec.Code)
	}
	_, list = h.do(t, http.MethodGet, base+"?projection=summary", nil)
	if n := len(list["skills"].([]any)); n != 0 {
		t.Fatalf("deleted skill still listed: %d", n)
	}
}
