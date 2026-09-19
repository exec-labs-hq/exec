package orchestration

import (
	"encoding/json"
	"testing"
)

func TestSettingsClampPinsConcurrencyToTheProductValues(t *testing.T) {
	// Concurrency is not a preference any more. Whatever a client sends, and
	// whatever an organization saved back when the selectors existed, the
	// server answers with what it will actually apply.
	for _, requested := range []Settings{
		{MaxActiveWorkers: 999, MaxActiveMutationWorkers: 99},
		{MaxActiveWorkers: 0, MaxActiveMutationWorkers: 0},
		{MaxActiveWorkers: 4, MaxActiveMutationWorkers: 1},
		{MaxActiveWorkers: -7, MaxActiveMutationWorkers: -1},
	} {
		got := requested.clamp()
		if got.MaxActiveWorkers != activeWorkersInRun {
			t.Fatalf("worker concurrency not pinned for %+v: %d", requested, got.MaxActiveWorkers)
		}
		if got.MaxActiveMutationWorkers != activeMutationWorkersInRun {
			t.Fatalf("writer concurrency not pinned for %+v: %d", requested, got.MaxActiveMutationWorkers)
		}
	}
}

func TestSettingsClampPreservesRealPreferences(t *testing.T) {
	// The two remaining switches are genuine preferences and must survive.
	got := Settings{OpenTabsInBackground: false, DelegationEnabled: false}.clamp()
	if got.OpenTabsInBackground || got.DelegationEnabled {
		t.Fatalf("a user preference was overwritten: %+v", got)
	}
	on := Settings{OpenTabsInBackground: true, DelegationEnabled: true}.clamp()
	if !on.OpenTabsInBackground || !on.DelegationEnabled {
		t.Fatalf("a user preference was overwritten: %+v", on)
	}
}

func TestDefaultSettingsLeaveRoomForOtherChats(t *testing.T) {
	// The per-run allowance must stay below the desktop machine ceiling of
	// 64, or one run could consume every slot on the computer.
	got := DefaultSettings()
	if got.MaxActiveWorkers >= 64 {
		t.Fatalf("per-run concurrency must stay under the machine ceiling: %d", got.MaxActiveWorkers)
	}
	if got.MaxActiveMutationWorkers != 1 {
		t.Fatalf("a shared worktree admits one writer: %d", got.MaxActiveMutationWorkers)
	}
}

func TestValidateRoleInputRejectsBadShapes(t *testing.T) {
	valid := RoleInput{
		Name:               "Implementer",
		MutationCapability: "mutating",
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
	}
	for name, input := range cases {
		if err := validateRoleInput(input); err == nil {
			t.Fatalf("%s must be rejected", name)
		}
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
