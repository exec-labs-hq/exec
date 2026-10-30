package orchestration

import (
	"encoding/json"
	"testing"
)

func TestDefaultSettingsEnableDelegationAndBackgroundTabs(t *testing.T) {
	got := DefaultSettings()
	if !got.DelegationEnabled || !got.OpenTabsInBackground || got.RsiSwarmEnabled {
		t.Fatalf("defaults must enable delegation and background tabs and disable rsi swarm: %+v", got)
	}
}

func TestSettingsWireShapeCarriesNoConcurrencyFields(t *testing.T) {
	// Concurrency is a product constant, so a worker count never reaches a
	// client and a client can never send one.
	raw, err := json.Marshal(DefaultSettings())
	if err != nil {
		t.Fatal(err)
	}
	var fields map[string]any
	if err := json.Unmarshal(raw, &fields); err != nil {
		t.Fatal(err)
	}
	if len(fields) != 3 {
		t.Fatalf("settings must expose exactly three fields, got %v", fields)
	}
}

func TestValidateRoleInputRejectsBadShapes(t *testing.T) {
	valid := RoleInput{
		Name:               "Implementer",
		MutationCapability: "mutating",
		CanDelegate:        true,
		ClientRequestID:    stringPtr("save-req-12345678"),
		Candidates: []RoleCandidateInput{
			{InterfaceMode: "managed", HarnessID: "codex"},
		},
	}
	if err := validateRoleInput(valid); err != nil {
		t.Fatalf("a valid role must pass: %v", err)
	}
	cases := map[string]RoleInput{
		"empty name":             {Name: "", MutationCapability: "mutating"},
		"bad capability":         {Name: "X", MutationCapability: "sometimes"},
		"bad interface":          {Name: "X", MutationCapability: "mutating", Candidates: []RoleCandidateInput{{InterfaceMode: "psychic", HarnessID: "codex"}}},
		"empty harness":          {Name: "X", MutationCapability: "read_only", Candidates: []RoleCandidateInput{{InterfaceMode: "managed", HarnessID: "  "}}},
		"more than one fallback": {Name: "X", MutationCapability: "read_only", Candidates: make([]RoleCandidateInput, maxCandidates+1)},
		"effort without model":   {Name: "X", MutationCapability: "read_only", Candidates: []RoleCandidateInput{{InterfaceMode: "managed", HarnessID: "codex", ModelEffort: stringPtr("medium")}}},
		"short clientRequestId":  {Name: "X", MutationCapability: "read_only", ClientRequestID: stringPtr("short")},
	}
	for name, input := range cases {
		if err := validateRoleInput(input); err == nil {
			t.Fatalf("%s must be rejected", name)
		}
	}
}

func TestResolveRoleNameCollisionNumbersSuffixesCleanly(t *testing.T) {
	names := map[string]bool{"auditor": true, "auditor 2": true}
	slugs := map[string]bool{"auditor": true, "auditor-2": true}
	name, slug := resolveRoleNameCollision("Auditor", "role_fallback", names, slugs)
	if name != "Auditor 3" || slug != "auditor-3" {
		t.Fatalf("expected Auditor 3 / auditor-3, got %q / %q", name, slug)
	}
}

func TestValidateBuiltinRoleRouteOnlyAdmitsKnownRolesWithOnePrimary(t *testing.T) {
	valid := []RoleCandidateInput{{InterfaceMode: "managed", HarnessID: "codex"}}
	if err := validateBuiltinRoleRoute("builtin_implementer", valid); err != nil {
		t.Fatalf("a built-in route with one coding agent must pass: %v", err)
	}
	if err := validateBuiltinRoleRoute("builtin_unknown", valid); err == nil {
		t.Fatal("an unknown built-in role must be refused")
	}
	if err := validateBuiltinRoleRoute("builtin_implementer", nil); err == nil {
		t.Fatal("a built-in route without a primary must be refused")
	}
}

func TestValidateRoleInputRequiresAnOptionalFallbackToChangeAgentOrModel(t *testing.T) {
	model := "gpt-5.6"
	base := RoleInput{
		Name:               "Implementer",
		MutationCapability: "mutating",
		Candidates: []RoleCandidateInput{
			{InterfaceMode: "managed", HarnessID: "codex", ModelID: &model},
			{InterfaceMode: "managed", HarnessID: "codex", ModelID: &model},
		},
	}
	if err := validateRoleInput(base); err == nil {
		t.Fatal("an identical fallback must be refused")
	}
	base.Candidates[1].ModelID = stringPtr("gpt-5.6-mini")
	if err := validateRoleInput(base); err != nil {
		t.Fatalf("a different model on the same agent must be allowed: %v", err)
	}
}

func stringPtr(value string) *string { return &value }

func TestValidateSkillInputRejectsEmpty(t *testing.T) {
	if err := validateSkillInput(SkillInput{Name: "Review checklist", Body: "Check the tests."}); err != nil {
		t.Fatalf("a valid skill must pass: %v", err)
	}
	if err := validateSkillInput(SkillInput{Name: "", Body: "x"}); err == nil {
		t.Fatal("an empty name must be rejected")
	}
	if err := validateSkillInput(SkillInput{Name: "x", Body: "  "}); err == nil {
		t.Fatal("an empty body must be rejected")
	}
}

func TestSlugifyIsStableAsciiAndFallsBack(t *testing.T) {
	if got := slugify("Release Notes Writer", "fallback"); got != "release-notes-writer" {
		t.Fatalf("unexpected slug: %q", got)
	}
	if got := slugify("   ", "role_123"); got != "role_123" {
		t.Fatalf("empty name must use the fallback, got %q", got)
	}
}

func TestEmptyRolesEnvelopeMarshalsAsEmptyArray(t *testing.T) {
	roles := []Role{}
	payload, err := json.Marshal(map[string]any{"roles": roles})
	if err != nil {
		t.Fatalf("failed to marshal roles envelope: %v", err)
	}
	if string(payload) != `{"roles":[]}` {
		t.Fatalf("expected {\"roles\":[]}, got %s", string(payload))
	}
}
