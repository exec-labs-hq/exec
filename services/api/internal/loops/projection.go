package loops

import (
	"regexp"
	"strings"
	"time"

	"github.com/exec/api/internal/cloudrepos"
)

// LoopProjection is the complete definition state a device publishes.
//
// It is complete on purpose. A partial patch would need the sender and this
// service to agree about what was omitted, and a lost or reordered message would
// leave them disagreeing forever. Sending everything makes a repeat harmless and
// a gap survivable.
type LoopProjection struct {
	ID            string
	Project       cloudrepos.Identity
	Name          string
	Objective     string
	Type          Type
	State         State
	Schedule      *Schedule
	MaxRunSeconds int
	Version       int64
	// Deleted projects the person's deletion. The row is kept and tombstoned so
	// Runs already recorded against it stay readable, which is why deletion is a
	// field of the normal projection and not a separate verb.
	Deleted bool
}

// reasonCodePattern bounds a Run's reason to a finite machine token.
//
// A device may not send prose here. Prose is where a filesystem path, a branch
// name, or a fragment of somebody's objective ends up in a record their whole
// organization can read, and no amount of care at the sending end makes that
// safe to accept at the receiving end.
var reasonCodePattern = regexp.MustCompile(`^[a-z][a-z0-9_]{0,63}$`)

// Validate checks a definition projection against the bounds the schema and the
// product both rely on.
func (p LoopProjection) Validate() error {
	if !ValidIdentifier(p.ID) || p.Version <= 0 {
		return ErrValidation
	}
	if !p.Project.Valid() {
		return ErrValidation
	}
	if n := len(strings.TrimSpace(p.Name)); n == 0 || n > MaxNameLength {
		return ErrValidation
	}
	if n := len(strings.TrimSpace(p.Objective)); n == 0 || n > MaxObjectiveLength {
		return ErrValidation
	}
	if p.State != StateEnabled && p.State != StatePaused {
		return ErrValidation
	}
	if p.MaxRunSeconds < MinRunSeconds || p.MaxRunSeconds > MaxRunSeconds {
		return ErrValidation
	}
	switch p.Type {
	case TypeGoal:
		if p.Schedule != nil {
			return ErrValidation
		}
	case TypeScheduled:
		if p.Schedule == nil {
			return ErrValidation
		}
		if err := p.Schedule.Validate(); err != nil {
			return err
		}
		// A Run holds its Loop's only active slot until it finishes or hits its
		// limit. If the limit is at least as long as the gap between occurrences,
		// the next occurrence can never be admitted, so the person has configured
		// a schedule that will silently skip forever. Refuse it here rather than
		// let them discover it a week later.
		if p.MaxRunSeconds >= ShortestIntervalSeconds(p.Schedule.Weekdays) {
			return ErrValidation
		}
	default:
		return ErrValidation
	}
	return nil
}

// Normalized returns the projection as it will be stored.
func (p LoopProjection) Normalized() LoopProjection {
	p.Name = strings.TrimSpace(p.Name)
	p.Objective = strings.TrimSpace(p.Objective)
	p.Project = p.Project.Normalize()
	if p.Schedule != nil {
		schedule := *p.Schedule
		schedule.Timezone = strings.TrimSpace(schedule.Timezone)
		p.Schedule = &schedule
	}
	return p
}

// RunProjection is the complete summary state a device publishes for one Run.
// It carries no path, no report body, no digest, and no free text.
type RunProjection struct {
	ID                string
	LoopID            string
	DefinitionVersion int64
	TriggerKind       TriggerKind
	Status            RunStatus
	ReasonCode        string
	ScheduledFor      *time.Time
	StartedAt         *time.Time
	FinishedAt        *time.Time
	Version           int64
}

// Validate checks a Run projection for internal consistency.
//
// The status-to-timestamp rules are checked here rather than trusted, because a
// summary that says a Run finished while claiming no finish time is a summary
// that will be rendered as something untrue.
func (p RunProjection) Validate() error {
	if !ValidIdentifier(p.ID) || !ValidIdentifier(p.LoopID) {
		return ErrValidation
	}
	if p.Version <= 0 || p.DefinitionVersion <= 0 {
		return ErrValidation
	}
	if !ValidTriggerKind(p.TriggerKind) || !ValidRunStatus(p.Status) {
		return ErrValidation
	}
	// A scheduled occurrence is identified by its instant, and only a scheduled
	// occurrence has one. Allowing a manual Run to carry one would let it collide
	// with a real occurrence in the uniqueness index.
	if (p.TriggerKind == TriggerSchedule) != (p.ScheduledFor != nil) {
		return ErrValidation
	}
	if TerminalStatus(p.Status) != (p.FinishedAt != nil) {
		return ErrValidation
	}
	if p.StartedAt != nil && p.FinishedAt != nil && p.FinishedAt.Before(*p.StartedAt) {
		return ErrValidation
	}
	// Blocked and failed are states a person is expected to act on, so they must
	// say why. Every other state may, and none may say it in prose.
	if p.ReasonCode == "" {
		if p.Status == RunBlocked || p.Status == RunFailed {
			return ErrValidation
		}
		return nil
	}
	if !reasonCodePattern.MatchString(p.ReasonCode) {
		return ErrValidation
	}
	return nil
}
