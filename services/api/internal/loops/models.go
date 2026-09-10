// Package loops owns the organization-scoped read model for Loops and Runs.
//
// A Loop is a reusable objective bound to a Project; a Run is one occurrence of
// it. Both are executed by the Mac that owns them, whose SQLite ledger is the
// authority for schedule, admission, workspace, and outcome. This package stores
// a lagging projection of that truth so a teammate can see what exists and how
// it has been going, and it can start, stop, or reschedule exactly nothing.
//
// Because it is a projection, every write here is idempotent and monotonic
// rather than a transactional edit: the owning device sends complete state with
// its own version, later versions win, and an older or repeated one is an
// acknowledged retry rather than a conflict. Nothing in this package trusts a
// client-supplied actor identity; the verified user and active organization
// arrive from middleware.
package loops

import (
	"errors"
	"regexp"
	"strings"
	"time"
)

// Domain errors. Handlers map these to the shared error envelope; nothing here
// knows about HTTP.
var (
	ErrNotFound   = errors.New("loop not found")
	ErrForbidden  = errors.New("forbidden")
	ErrValidation = errors.New("validation")
	// ErrIDTaken reports a client-reserved id that already belongs to somebody
	// else. It is deliberately distinct from a stale projection: one is a retry,
	// the other means two installations picked the same identifier and must not
	// be merged.
	ErrIDTaken = errors.New("identifier already in use")
	// ErrImmutable reports an attempt to move a Loop to another Project or change
	// what kind of Loop it is. Either would silently rewrite the meaning of every
	// Run already recorded against it.
	ErrImmutable = errors.New("immutable field changed")
)

// Type is what triggers a Loop. Event is intentionally absent: there is no event
// service to trust yet, so it cannot be persisted, only shown as coming soon.
type Type string

const (
	TypeGoal      Type = "goal"
	TypeScheduled Type = "scheduled"
)

// State is whether the owning device should admit new Runs.
type State string

const (
	StateEnabled State = "enabled"
	StatePaused  State = "paused"
)

// RunStatus is the local Run lifecycle as last projected by the owning device.
//
// There is no `running`: this release prepares an isolated workspace and stops.
// Claiming otherwise in a status a teammate can read would be a lie with a
// database column behind it.
type RunStatus string

const (
	RunQueued            RunStatus = "queued"
	RunPreparing         RunStatus = "preparing"
	RunReady             RunStatus = "ready"
	RunBlocked           RunStatus = "blocked"
	RunFailed            RunStatus = "failed"
	RunTimeLimitExceeded RunStatus = "time_limit_exceeded"
	RunStopped           RunStatus = "stopped"
)

// TriggerKind records why a Run exists.
type TriggerKind string

const (
	TriggerGoalInitial TriggerKind = "goal_initial"
	TriggerSchedule    TriggerKind = "schedule"
	TriggerRunNow      TriggerKind = "run_now"
)

// Bounds the database also enforces. They are repeated here so a request is
// refused with an explanation instead of a constraint violation.
const (
	MaxNameLength      = 120
	MaxObjectiveLength = 16384
	MaxReasonLength    = 64
	MinRunSeconds      = 60
	MaxRunSeconds      = 86400
	// AllWeekdays is every day selected, which is what a person means by "daily".
	AllWeekdays = 0b111_1111
)

// Schedule is a Loop's recurrence: a local wall-clock time, a weekday mask where
// bit 0 is Monday, and an IANA timezone.
//
// There is no daily-or-weekly discriminator. Daily is the mask 127, and holding
// the same fact twice invites the two copies to disagree. Whether to say "Daily"
// or "Weekly" to a person is a rendering decision, made from the mask.
type Schedule struct {
	LocalTime string `json:"localTime"`
	Weekdays  int    `json:"weekdays"`
	Timezone  string `json:"timezone"`
}

var localTimePattern = regexp.MustCompile(`^([01][0-9]|2[0-3]):[0-5][0-9]$`)

// identifierPattern bounds every client-reserved id. Ids are used to build
// filesystem paths and activation keys on the desktop, so they are restricted to
// characters that cannot traverse, quote, or shell-escape anywhere downstream.
var identifierPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)

// ValidIdentifier reports whether a client-reserved id is acceptable.
func ValidIdentifier(id string) bool { return identifierPattern.MatchString(id) }

// Validate reports whether a schedule can be resolved to real instants.
//
// The timezone must load from the IANA database, because a schedule that cannot
// be resolved is a Loop that silently never runs. "Local" is rejected on
// purpose: it means "wherever this process happens to be", which would give one
// Loop different meanings on the API server and on the person's Mac.
func (s Schedule) Validate() error {
	if !localTimePattern.MatchString(s.LocalTime) {
		return ErrValidation
	}
	if s.Weekdays < 1 || s.Weekdays > AllWeekdays {
		return ErrValidation
	}
	zone := strings.TrimSpace(s.Timezone)
	if zone == "" || zone == "Local" || len(zone) > 64 {
		return ErrValidation
	}
	if _, err := time.LoadLocation(zone); err != nil {
		return ErrValidation
	}
	return nil
}

// ShortestIntervalSeconds returns the smallest gap between two consecutive
// occurrences of a weekday mask.
//
// A schedule fires at one time of day, so the gap is a whole number of days: the
// smallest run of consecutive selected days, wrapping around the week. One day
// selected is 7 days; every day selected is 1.
func ShortestIntervalSeconds(weekdays int) int {
	const day = 24 * 60 * 60
	if weekdays < 1 || weekdays > AllWeekdays {
		return 0
	}
	shortest := 7
	for from := 0; from < 7; from++ {
		if weekdays&(1<<from) == 0 {
			continue
		}
		for gap := 1; gap <= 7; gap++ {
			if weekdays&(1<<((from+gap)%7)) != 0 {
				if gap < shortest {
					shortest = gap
				}
				break
			}
		}
	}
	return shortest * day
}

// Loop is the portable Loop record plus the denormalized Project facts a reader
// without a local clone still needs. Device-local facts (worktree path, thread
// id, queue state) are deliberately absent.
type Loop struct {
	ID                string    `json:"id"`
	OrganizationID    string    `json:"organizationId"`
	CloudRepositoryID string    `json:"cloudRepositoryId"`
	OwnerUserID       string    `json:"ownerUserId"`
	Name              string    `json:"name"`
	Objective         string    `json:"objective"`
	Type              Type      `json:"type"`
	State             State     `json:"state"`
	Schedule          *Schedule `json:"schedule,omitempty"`
	MaxRunSeconds     int       `json:"maxRunSeconds"`
	Version           int64     `json:"version"`
	CreatedAt         time.Time `json:"createdAt"`
	UpdatedAt         time.Time `json:"updatedAt"`

	ProjectName      string `json:"projectName"`
	CanonicalRemote  string `json:"canonicalRemote"`
	RepositoryOrigin string `json:"repositoryOrigin"`

	// LatestRun is the newest Run summary for this Loop, so the index does not
	// need a second request per row. Absent when the Loop has never run.
	LatestRun *RunSummary `json:"latestRun,omitempty"`
}

// RunSummary is one occurrence as last projected by the owning device.
//
// ProjectedAt is when this service accepted that projection, not when the device
// believed it. A reader needs it: without it a device that went offline
// mid-preparation is indistinguishable from one that is still working.
type RunSummary struct {
	ID                string      `json:"id"`
	OrganizationID    string      `json:"organizationId"`
	LoopID            string      `json:"loopId"`
	DefinitionVersion int64       `json:"definitionVersion"`
	TriggerKind       TriggerKind `json:"triggerKind"`
	Status            RunStatus   `json:"status"`
	ReasonCode        *string     `json:"reasonCode,omitempty"`
	ScheduledFor      *time.Time  `json:"scheduledFor,omitempty"`
	StartedAt         *time.Time  `json:"startedAt,omitempty"`
	FinishedAt        *time.Time  `json:"finishedAt,omitempty"`
	Version           int64       `json:"version"`
	ProjectedAt       time.Time   `json:"projectedAt"`
	CreatedAt         time.Time   `json:"createdAt"`
}

// TerminalStatus reports whether a Run can never change again.
func TerminalStatus(s RunStatus) bool {
	return s == RunFailed || s == RunTimeLimitExceeded || s == RunStopped
}

// ValidRunStatus reports whether a value is a known Run status.
func ValidRunStatus(s RunStatus) bool {
	switch s {
	case RunQueued, RunPreparing, RunReady, RunBlocked, RunFailed, RunTimeLimitExceeded, RunStopped:
		return true
	}
	return false
}

// ValidTriggerKind reports whether a value is a known trigger.
func ValidTriggerKind(k TriggerKind) bool {
	return k == TriggerGoalInitial || k == TriggerSchedule || k == TriggerRunNow
}
