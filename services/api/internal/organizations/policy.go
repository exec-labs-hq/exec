// Package organizations owns Exec's cloud organization domain: validation,
// authorization policy, persistence, and cross-system mutation reconciliation.
//
// Clerk is authoritative for organization identity, membership, and roles.
// Postgres stores the complete read model plus every Exec-specific concern
// (usage ownership, audit trail, verification presentation, reconciliation).
// Nothing in this package trusts a client-supplied role or actor identity.
package organizations

import "sort"

// Role is an Exec organization role. The initial product deliberately ships
// exactly two roles; custom roles and permissions are out of scope.
type Role string

const (
	RoleAdmin  Role = "org:admin"
	RoleMember Role = "org:member"
)

// ValidRole reports whether a value is one of the two supported roles.
func ValidRole(value string) bool {
	return Role(value) == RoleAdmin || Role(value) == RoleMember
}

// Capability is a server-owned permission name. React renders from resolved
// capabilities and never reconstructs policy from a role string, but the API
// independently enforces every request regardless of what the client rendered.
type Capability string

const (
	CapabilityOrganizationRead    Capability = "organization.read"
	CapabilityOrganizationUpdate  Capability = "organization.update"
	CapabilityOrganizationArchive Capability = "organization.archive"
	CapabilityMembersRead         Capability = "members.read"
	CapabilityMembersInvite       Capability = "members.invite"
	CapabilityMembersManage       Capability = "members.manage"
	CapabilityInvitationsRead     Capability = "invitations.read"
	CapabilityInvitationsManage   Capability = "invitations.manage"
	CapabilityDomainsManage       Capability = "domains.manage"
	CapabilityUsageReadSelf       Capability = "usage.read_self"
	CapabilityUsageReadAll        Capability = "usage.read_all"
	// Cadence plans. These are coarse org-role gates: any active member may read
	// and create/edit plans. Per-plan ownership (only the owner may edit,
	// confirm, or ingest a specific plan) is enforced server-side in the plans
	// service against the authenticated user, never by role alone.
	CapabilityPlansRead  Capability = "plans.read"
	CapabilityPlansWrite Capability = "plans.write"
	// Loops. Reading is an ordinary member capability, so a team can see what
	// their organization automates. Writing is narrower than it looks: the
	// capability admits the request, and the loops service then requires the
	// authenticated user to be the Loop's owner, because a Loop's records are
	// claims about what happened on one specific person's Mac and only that Mac
	// can make them. There is no device registry yet to widen this safely.
	CapabilityLoopsRead  Capability = "loops.read"
	CapabilityLoopsWrite Capability = "loops.write"
	// Goals are the team execution projection. As with Loops, every active
	// member can read it while the service narrows writes to the owning device.
	CapabilityGoalsRead  Capability = "goals.read"
	CapabilityGoalsWrite Capability = "goals.write"
	// Orchestration configuration - delegation settings, roles, and authored
	// skills - is shared team state, so reading and writing it are both ordinary
	// member capabilities, exactly like plans and loops. A role a teammate
	// defines is the team's, not one admin's.
	CapabilityOrchestrationRead  Capability = "orchestration.read"
	CapabilityOrchestrationWrite Capability = "orchestration.write"
)

// memberCapabilities is the floor every member of an organization receives.
var memberCapabilities = []Capability{
	CapabilityOrganizationRead,
	CapabilityMembersRead,
	CapabilityUsageReadSelf,
	CapabilityPlansRead,
	CapabilityPlansWrite,
	CapabilityLoopsRead,
	CapabilityLoopsWrite,
	CapabilityGoalsRead,
	CapabilityGoalsWrite,
	CapabilityOrchestrationRead,
	CapabilityOrchestrationWrite,
}

// adminOnlyCapabilities are added on top of the member floor.
var adminOnlyCapabilities = []Capability{
	CapabilityOrganizationUpdate,
	CapabilityOrganizationArchive,
	CapabilityMembersInvite,
	CapabilityMembersManage,
	CapabilityInvitationsRead,
	CapabilityInvitationsManage,
	CapabilityDomainsManage,
	CapabilityUsageReadAll,
}

// CapabilitiesFor resolves the exact capability set for a role. An unknown role
// resolves to no capabilities so a future provider role can never be silently
// treated as an administrator.
func CapabilitiesFor(role string) []Capability {
	switch Role(role) {
	case RoleMember:
		return sortedCopy(memberCapabilities)
	case RoleAdmin:
		combined := make([]Capability, 0, len(memberCapabilities)+len(adminOnlyCapabilities))
		combined = append(combined, memberCapabilities...)
		combined = append(combined, adminOnlyCapabilities...)
		return sortedCopy(combined)
	default:
		return []Capability{}
	}
}

// HasCapability is the single authorization predicate used by middleware and
// services. It is intentionally an allowlist lookup, never a role comparison at
// the call site.
func HasCapability(role string, capability Capability) bool {
	for _, granted := range CapabilitiesFor(role) {
		if granted == capability {
			return true
		}
	}
	return false
}

// CapabilityStrings renders capabilities for the JSON contract.
func CapabilityStrings(capabilities []Capability) []string {
	out := make([]string, 0, len(capabilities))
	for _, capability := range capabilities {
		out = append(out, string(capability))
	}
	return out
}

func sortedCopy(in []Capability) []Capability {
	out := make([]Capability, len(in))
	copy(out, in)
	sort.Slice(out, func(a, b int) bool { return out[a] < out[b] })
	return out
}
