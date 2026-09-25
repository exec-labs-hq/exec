package organizations

import (
	"strings"
	"testing"
)

func TestMemberNeverReceivesAdministrativeCapabilities(t *testing.T) {
	forbidden := []Capability{
		CapabilityOrganizationUpdate, CapabilityOrganizationArchive, CapabilityMembersInvite,
		CapabilityMembersManage, CapabilityInvitationsRead, CapabilityInvitationsManage,
		CapabilityDomainsManage, CapabilityUsageReadAll,
	}
	for _, capability := range forbidden {
		if HasCapability(string(RoleMember), capability) {
			t.Fatalf("member must not hold %s", capability)
		}
		if !HasCapability(string(RoleAdmin), capability) {
			t.Fatalf("admin must hold %s", capability)
		}
	}
}

func TestUnknownRoleResolvesToNoCapabilities(t *testing.T) {
	// A future provider role must never be silently treated as an admin.
	for _, role := range []string{"", "org:owner", "admin", "ORG:ADMIN"} {
		if got := CapabilitiesFor(role); len(got) != 0 {
			t.Fatalf("role %q resolved to %v", role, got)
		}
		if HasCapability(role, CapabilityOrganizationRead) {
			t.Fatalf("role %q must not read organizations", role)
		}
	}
}

func TestMemberFloorIsGrantedToBothRoles(t *testing.T) {
	for _, role := range []Role{RoleMember, RoleAdmin} {
		for _, capability := range memberCapabilities {
			if !HasCapability(string(role), capability) {
				t.Fatalf("%s must hold %s", role, capability)
			}
		}
	}
}

func TestCapabilitiesExcludeRetiredPlanProduct(t *testing.T) {
	for _, role := range []Role{RoleMember, RoleAdmin} {
		for _, capability := range CapabilityStrings(CapabilitiesFor(string(role))) {
			if strings.HasPrefix(capability, "plans.") {
				t.Fatalf("%s received retired Plan capability %q", role, capability)
			}
		}
	}
}

func TestValidRoleRejectsAnythingOutsideTheTwoProductRoles(t *testing.T) {
	if !ValidRole("org:admin") || !ValidRole("org:member") {
		t.Fatal("product roles must validate")
	}
	for _, role := range []string{"", "org:owner", "member", "org:admin "} {
		if ValidRole(role) {
			t.Fatalf("role %q must not validate", role)
		}
	}
}
