// Package orchestration owns organization-scoped delegation configuration:
// settings, roles (with their ordered coding-agent route), and authored skills.
//
// This is authoritative team state, not a projection of a device. The desktop
// reads and writes it here, exactly as it does organization membership. Nothing
// in this package describes a running worker; that is machine-local state on the
// laptop executing the work.
package orchestration

import (
	"regexp"
	"strings"
	"time"
)

// Settings are the delegation preferences for one organization.
//
// MaxActiveWorkers and MaxActiveMutationWorkers are no longer preferences.
// They remain on the wire so an older desktop build still receives a
// well-formed payload, but the server pins them to the product values in
// clamp(): concurrency belongs to the orchestrator and the machine, not to a
// number somebody picked once in a settings pane.
type Settings struct {
	MaxActiveWorkers         int  `json:"maxActiveWorkers"`
	MaxActiveMutationWorkers int  `json:"maxActiveMutationWorkers"`
	OpenTabsInBackground     bool `json:"openTabsInBackground"`
	DelegationEnabled        bool `json:"delegationEnabled"`
}

// Concurrency allowed inside one run.
//
// Generous headroom for an orchestrator that wants real parallelism, while
// staying well under the desktop's machine ceiling so one long-running plan
// cannot consume every slot and starve the interactive chats beside it.
const activeWorkersInRun = 16

// Concurrent file-changing workers allowed inside one run.
//
// One, and not configurable. Workers in a run share a worktree, so this is a
// correctness rule rather than a capacity preference: the orchestrator is
// expected to sequence writes, and the write lease enforces it if it errs.
const activeMutationWorkersInRun = 1

// DefaultSettings is what an organization sees before anyone changes it.
func DefaultSettings() Settings {
	return Settings{
		MaxActiveWorkers:         activeWorkersInRun,
		MaxActiveMutationWorkers: activeMutationWorkersInRun,
		OpenTabsInBackground:     true,
		DelegationEnabled:        true,
	}
}

// clamp normalizes a requested setting to what the product actually applies.
//
// The two concurrency fields are pinned rather than range-checked. They were
// user-facing in an earlier release, so organizations still carry whatever
// number was saved then; honouring it would silently cap an orchestrator at a
// value nobody can see or change any more. Pinning here makes both the read
// and the write path return the truth.
func (s Settings) clamp() Settings {
	s.MaxActiveWorkers = activeWorkersInRun
	s.MaxActiveMutationWorkers = activeMutationWorkersInRun
	return s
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
	SkillID            *string              `json:"skillId"`
	Candidates         []RoleCandidateInput `json:"candidates"`
}

type RoleCandidateInput struct {
	InterfaceMode string  `json:"interfaceMode"`
	HarnessID     string  `json:"harnessId"`
	ModelID       *string `json:"modelId"`
	ModelEffort   *string `json:"modelEffort"`
}

// BuiltinRoleRoute is the organization-owned candidate order for one shipped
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

// SkillInput is a create-or-replace request. A nil ID means create.
type SkillInput struct {
	ID   *string `json:"id"`
	Name string  `json:"name"`
	Body string  `json:"body"`
}

// -- validation ---------------------------------------------------------------

const (
	maxRoleName     = 60
	maxRoleSummary  = 240
	maxInstructions = 8000
	maxSkillName    = 60
	maxSkillBody    = 32768
	maxCandidates   = 2
	maxHarnessID    = 64
	maxModelEffort  = 64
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
	return validateCandidates(in.Candidates)
}

func validateBuiltinRoleRoute(roleID string, candidates []RoleCandidateInput) error {
	if !builtinRoleIDs[roleID] {
		return invalid("That worker role cannot be configured.")
	}
	if len(candidates) == 0 {
		return invalid("Choose a primary coding agent.")
	}
	return validateCandidates(candidates)
}

func validateCandidates(candidates []RoleCandidateInput) error {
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
