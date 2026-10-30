package orchestration

import "testing"

func TestBuiltinRoleRoutesAcceptAllEightGeneralPurposeRoles(t *testing.T) {
	candidates := []RoleCandidateInput{{InterfaceMode: "managed", HarnessID: "codex"}}
	roles := []string{
		"builtin_planner", "builtin_implementer", "builtin_reviewer", "builtin_investigator",
		"builtin_writer", "builtin_analyst", "builtin_designer", "builtin_verifier",
	}
	for _, role := range roles {
		if err := validateBuiltinRoleRoute(role, candidates); err != nil {
			t.Errorf("%s must be configurable: %v", role, err)
		}
	}
	if len(builtinRoleIDs) != len(roles) {
		t.Errorf("allowlist has %d roles, want %d", len(builtinRoleIDs), len(roles))
	}
	for _, role := range []string{"", "builtin_unknown", "writer", "builtin_Writer", "builtin_writer "} {
		if err := validateBuiltinRoleRoute(role, candidates); err == nil {
			t.Errorf("%q must be rejected", role)
		}
	}
}
