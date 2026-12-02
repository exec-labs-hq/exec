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

func TestReadOnlyCapabilityEnforcementAcrossBuiltinsAndCustomRoles(t *testing.T) {
	const wantMsg = "Read-only worker roles can only use coding agents that enforce read-only access."
	enforcing := []string{
		"codex", "claude_code", "pi", "copilot",
		"kimi_code", "antigravity_cli", "muse_code", "omp",
	}
	nonEnforcing := []string{"opencode", "cursor", "grok_build", "hermes", "custom_agent"}
	readOnlyBuiltins := []string{"builtin_reviewer", "builtin_investigator", "builtin_analyst"}
	mutatingBuiltins := []string{"builtin_planner", "builtin_implementer", "builtin_writer", "builtin_designer", "builtin_verifier"}

	for _, harness := range enforcing {
		cand := []RoleCandidateInput{{InterfaceMode: "managed", HarnessID: harness}}
		for _, roleID := range readOnlyBuiltins {
			if err := validateBuiltinRoleRoute(roleID, cand); err != nil {
				t.Fatalf("read-only builtin %s rejected enforcing harness %s: %v", roleID, harness, err)
			}
		}
		if err := validateRoleInput(RoleInput{Name: "RO", MutationCapability: "read_only", Candidates: cand}); err != nil {
			t.Fatalf("custom read_only role rejected enforcing harness %s: %v", harness, err)
		}
	}

	for _, harness := range nonEnforcing {
		cand := []RoleCandidateInput{{InterfaceMode: "managed", HarnessID: harness}}
		fallbackCand := []RoleCandidateInput{
			{InterfaceMode: "managed", HarnessID: "codex"},
			{InterfaceMode: "managed", HarnessID: harness},
		}
		for _, roleID := range readOnlyBuiltins {
			if err := validateBuiltinRoleRoute(roleID, cand); err == nil || err.Error() != wantMsg {
				t.Fatalf("%s primary %s err = %v, want %q", roleID, harness, err, wantMsg)
			}
			if err := validateBuiltinRoleRoute(roleID, fallbackCand); err == nil || err.Error() != wantMsg {
				t.Fatalf("%s fallback %s err = %v, want %q", roleID, harness, err, wantMsg)
			}
		}
		if err := validateRoleInput(RoleInput{Name: "RO", MutationCapability: "read_only", Candidates: cand}); err == nil || err.Error() != wantMsg {
			t.Fatalf("custom read_only primary %s err = %v, want %q", harness, err, wantMsg)
		}
		if err := validateRoleInput(RoleInput{Name: "RO", MutationCapability: "read_only", Candidates: fallbackCand}); err == nil || err.Error() != wantMsg {
			t.Fatalf("custom read_only fallback %s err = %v, want %q", harness, err, wantMsg)
		}
		for _, roleID := range mutatingBuiltins {
			if err := validateBuiltinRoleRoute(roleID, cand); err != nil {
				t.Fatalf("mutating builtin %s should allow %s: %v", roleID, harness, err)
			}
		}
	}

	terminalCand := []RoleCandidateInput{{InterfaceMode: "terminal", HarnessID: "codex"}}
	for _, roleID := range readOnlyBuiltins {
		if err := validateBuiltinRoleRoute(roleID, terminalCand); err == nil || err.Error() != wantMsg {
			t.Fatalf("%s terminal mode err = %v, want %q", roleID, err, wantMsg)
		}
	}
	if err := validateRoleInput(RoleInput{Name: "RO", MutationCapability: "read_only", Candidates: terminalCand}); err == nil || err.Error() != wantMsg {
		t.Fatalf("custom read_only terminal mode err = %v, want %q", err, wantMsg)
	}
}
