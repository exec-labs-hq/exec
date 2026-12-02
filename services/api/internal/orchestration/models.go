// Package orchestration owns per-user delegation configuration:
// settings, roles (with their ordered coding-agent route), and authored skills.
//
// This is authoritative account state, not a projection of a device. The desktop
// reads and writes it here. Nothing
// in this package describes a running worker; that is machine-local state on the
// laptop executing the work.
package orchestration

import (
	"fmt"
	"regexp"
	"strings"
	"time"
)

// Settings are the delegation preferences for one user.
//
// Concurrency is not a preference: it belongs to the orchestrator and the
// machine, so no worker-count field exists here.
type Settings struct {
	OpenTabsInBackground bool `json:"openTabsInBackground"`
	DelegationEnabled    bool `json:"delegationEnabled"`
	RsiSwarmEnabled      bool `json:"rsiSwarmEnabled"`
}

// DefaultSettings is what a user sees before changing anything.
func DefaultSettings() Settings {
	return Settings{
		OpenTabsInBackground: true,
		DelegationEnabled:    true,
		RsiSwarmEnabled:      false,
	}
}

// RoleCandidate is one place in a role's ordered fallback route.
type RoleCandidate struct {
	Position      int     `json:"position"`
	InterfaceMode string  `json:"interfaceMode"`
	HarnessID     string  `json:"harnessId"`
	ModelID       *string `json:"modelId"`
	ModelEffort   *string `json:"modelEffort"`
}

// Role is a job a worker can be delegated, plus the ordered agents that may do
// it and the optional skill delivered ahead of its task.
type Role struct {
	ID                 string          `json:"id"`
	BuiltIn            bool            `json:"builtIn"`
	Slug               string          `json:"slug"`
	Name               string          `json:"name"`
	Summary            string          `json:"summary"`
	Instructions       string          `json:"instructions"`
	MutationCapability string          `json:"mutationCapability"`
	PlannerCapability  bool            `json:"plannerCapability"`
	CanDelegate        bool            `json:"canDelegate"`
	SkillID            *string         `json:"skillId"`
	Candidates         []RoleCandidate `json:"candidates"`
}

// RoleInput is a create-or-replace request from the desktop. Ownership and ids
// are the server's; a nil ID means create.
type RoleInput struct {
	ID                 *string              `json:"id"`
	Name               string               `json:"name"`
	Summary            string               `json:"summary"`
	Instructions       string               `json:"instructions"`
	MutationCapability string               `json:"mutationCapability"`
	PlannerCapability  bool                 `json:"plannerCapability"`
	CanDelegate        bool                 `json:"canDelegate"`
	SkillID            *string              `json:"skillId"`
	ClientRequestID    *string              `json:"clientRequestId"`
	Candidates         []RoleCandidateInput `json:"candidates"`
}

type RoleCandidateInput struct {
	InterfaceMode string  `json:"interfaceMode"`
	HarnessID     string  `json:"harnessId"`
	ModelID       *string `json:"modelId"`
	ModelEffort   *string `json:"modelEffort"`
}

// BuiltinRoleRoute is the user-owned candidate order for one shipped
// role. The role's name, instructions, and safety policy remain product code.
type BuiltinRoleRoute struct {
	RoleID     string          `json:"roleId"`
	Candidates []RoleCandidate `json:"candidates"`
}

// Skill is a named block of instructions a role can reference and the desktop
// can publish.
type Skill struct {
	ID        string    `json:"id"`
	Name      string    `json:"name"`
	Slug      string    `json:"slug"`
	Body      string    `json:"body"`
	CreatedAt time.Time `json:"createdAt"`
	UpdatedAt time.Time `json:"updatedAt"`
}

// SkillSummary is a skill without its body. Lists and polls use it so a team's
// multi-kilobyte instruction text is only read when a skill is opened or run.
// Preview is the start of the body with leading blank space removed, enough for
// a one-line description.
type SkillSummary struct {
	ID        string    `json:"id"`
	Name      string    `json:"name"`
	Slug      string    `json:"slug"`
	Preview   string    `json:"preview"`
	CreatedAt time.Time `json:"createdAt"`
	UpdatedAt time.Time `json:"updatedAt"`
}

// SkillInput is a create-or-replace request. A nil ID means create.
type SkillInput struct {
	ID   *string `json:"id"`
	Name string  `json:"name"`
	Body string  `json:"body"`
}

// -- validation ---------------------------------------------------------------

const (
	maxRoleName        = 60
	maxRoleSummary     = 240
	maxInstructions    = 8000
	maxSkillName       = 60
	maxSkillBody       = 32768
	maxCandidates      = 2
	maxHarnessID       = 64
	maxModelEffort     = 64
	minClientRequestID = 8
	maxClientRequestID = 64
)

var slugStripper = regexp.MustCompile(`[^a-z0-9]+`)

// slugify makes a stable, ascii, human-readable key. A fallback keeps a
// non-ascii name (which would otherwise slug to empty) unique.
func slugify(name, fallback string) string {
	slug := strings.Trim(slugStripper.ReplaceAllString(strings.ToLower(strings.TrimSpace(name)), "-"), "-")
	if slug == "" {
		return fallback
	}
	if len(slug) > 40 {
		slug = slug[:40]
	}
	return slug
}

// resolveRoleNameCollision appends 2, 3, ... when a Save-as-Role request lands
// on a name or slug already owned by the user.
func resolveRoleNameCollision(baseName, fallbackID string, takenNames, takenSlugs map[string]bool) (string, string) {
	trimmed := strings.TrimSpace(baseName)
	slug := slugify(trimmed, fallbackID)
	if !takenNames[strings.ToLower(trimmed)] && !takenSlugs[slug] {
		return trimmed, slug
	}
	for suffix := 2; suffix < 1000; suffix++ {
		tail := fmt.Sprintf(" %d", suffix)
		stem := trimmed
		if len(stem)+len(tail) > maxRoleName {
			stem = strings.TrimSpace(stem[:maxRoleName-len(tail)])
		}
		candidateName := stem + tail
		candidateSlug := slugify(candidateName, fallbackID)
		if !takenNames[strings.ToLower(candidateName)] && !takenSlugs[candidateSlug] {
			return candidateName, candidateSlug
		}
	}
	return trimmed, fallbackID
}

// ValidationError is a request the caller can fix, mapped to 400 by the handler.
type ValidationError struct{ msg string }

func (e ValidationError) Error() string { return e.msg }

func invalid(msg string) error { return ValidationError{msg: msg} }

func validateRoleInput(in RoleInput) error {
	if strings.TrimSpace(in.Name) == "" || len(in.Name) > maxRoleName {
		return invalid("Give this role a shorter name.")
	}
	if len(in.Summary) > maxRoleSummary {
		return invalid("This role summary is too long.")
	}
	if len(in.Instructions) > maxInstructions {
		return invalid("These role instructions are too long.")
	}
	if in.MutationCapability != "read_only" && in.MutationCapability != "mutating" {
		return invalid("That is not a valid file capability.")
	}
	if in.ClientRequestID != nil {
		reqID := strings.TrimSpace(*in.ClientRequestID)
		if len(reqID) < minClientRequestID || len(reqID) > maxClientRequestID {
			return invalid("That save request identifier is not valid.")
		}
	}
	return validateCandidates(in.Candidates, in.MutationCapability == "read_only")
}

func validateBuiltinRoleRoute(roleID string, candidates []RoleCandidateInput) error {
	if !builtinRoleIDs[roleID] {
		return invalid("That worker role cannot be configured.")
	}
	if len(candidates) == 0 {
		return invalid("Choose a primary coding agent.")
	}
	return validateCandidates(candidates, readOnlyBuiltinRoleIDs[roleID])
}

func validateCandidates(candidates []RoleCandidateInput, requireReadOnlyEnforcement bool) error {
	if len(candidates) > maxCandidates {
		return invalid("A role can list one primary coding agent and one fallback.")
	}
	for _, candidate := range candidates {
		if candidate.InterfaceMode != "managed" && candidate.InterfaceMode != "terminal" {
			return invalid("That is not a valid coding-agent kind.")
		}
		harness := strings.TrimSpace(candidate.HarnessID)
		if harness == "" || len(harness) > maxHarnessID {
			return invalid("Choose a coding agent for every step of this route.")
		}
		if requireReadOnlyEnforcement && (candidate.InterfaceMode != "managed" || !readOnlyEnforcingHarnesses[candidate.HarnessID]) {
			return invalid("Read-only worker roles can only use coding agents that enforce read-only access.")
		}
		if candidate.ModelEffort != nil {
			effort := strings.TrimSpace(*candidate.ModelEffort)
			if candidate.InterfaceMode != "managed" || candidate.ModelID == nil || strings.TrimSpace(*candidate.ModelID) == "" || effort == "" || len(effort) > maxModelEffort {
				return invalid("Choose an effort offered by the selected model.")
			}
		}
	}
	if len(candidates) == 2 {
		primary, fallback := candidates[0], candidates[1]
		if primary.InterfaceMode == fallback.InterfaceMode &&
			strings.TrimSpace(primary.HarnessID) == strings.TrimSpace(fallback.HarnessID) &&
			normalizedModelID(primary.ModelID) == normalizedModelID(fallback.ModelID) {
			return invalid("Choose a different coding agent or model for the fallback.")
		}
	}
	return nil
}

func normalizedModelID(modelID *string) string {
	if modelID == nil {
		return ""
	}
	return strings.TrimSpace(*modelID)
}

var builtinRoleIDs = map[string]bool{
	"builtin_planner":      true,
	"builtin_implementer":  true,
	"builtin_reviewer":     true,
	"builtin_investigator": true,
	"builtin_writer":       true,
	"builtin_analyst":      true,
	"builtin_designer":     true,
	"builtin_verifier":     true,
}

var readOnlyBuiltinRoleIDs = map[string]bool{
	"builtin_reviewer":     true,
	"builtin_investigator": true,
	"builtin_researcher":   true,
	"builtin_analyst":      true,
}

var readOnlyEnforcingHarnesses = map[string]bool{
	"codex":           true,
	"claude_code":     true,
	"pi":              true,
	"copilot":         true,
	"kimi_code":       true,
	"antigravity_cli": true,
	"muse_code":       true,
	"omp":             true,
}

func validateSkillInput(in SkillInput) error {
	if strings.TrimSpace(in.Name) == "" || len(in.Name) > maxSkillName {
		return invalid("Give this skill a shorter name.")
	}
	if strings.TrimSpace(in.Body) == "" || len(in.Body) > maxSkillBody {
		return invalid("A skill needs a body that is not too long.")
	}
	return nil
}
