package goals

import (
	"regexp"
	"strings"
	"time"
)

const (
	MaxTitleLength     = 200
	MaxObjectiveLength = 16384
	MinRunSeconds      = 60
	MaxRunSeconds      = 2592000
)

var (
	identifierPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)
	goalKeyPattern    = regexp.MustCompile(`^[A-Z][A-Z0-9]*-[1-9][0-9]*$`)
	slugPattern       = regexp.MustCompile(`^[a-z0-9]+(?:-[a-z0-9]+)*$`)
	localTimePattern  = regexp.MustCompile(`^([01][0-9]|2[0-3]):[0-5][0-9]$`)
)

func (s Schedule) Validate() error {
	if !localTimePattern.MatchString(s.LocalTime) || s.Weekdays < 1 || s.Weekdays > 127 {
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

func (p GoalProjection) Normalized() GoalProjection {
	p.Key = strings.TrimSpace(p.Key)
	p.Slug = strings.TrimSpace(p.Slug)
	p.Title = strings.TrimSpace(p.Title)
	p.Objective = strings.TrimSpace(p.Objective)
	p.Project = p.Project.Normalize()
	if p.PlanID != nil {
		value := strings.TrimSpace(*p.PlanID)
		p.PlanID = &value
	}
	if p.Schedule != nil {
		schedule := *p.Schedule
		schedule.Timezone = strings.TrimSpace(schedule.Timezone)
		p.Schedule = &schedule
	}
	return p
}

func (p GoalProjection) Validate() error {
	if !identifierPattern.MatchString(p.ID) || !p.Project.Valid() || !goalKeyPattern.MatchString(p.Key) || !slugPattern.MatchString(p.Slug) || p.Version <= 0 {
		return ErrValidation
	}
	if len(p.Title) == 0 || len(p.Title) > MaxTitleLength || len(p.Objective) > MaxObjectiveLength {
		return ErrValidation
	}
	if p.Origin != OriginChat && p.Origin != OriginPlan && p.Origin != OriginSchedule {
		return ErrValidation
	}
	if p.Priority != PriorityNone && p.Priority != PriorityLow && p.Priority != PriorityMedium && p.Priority != PriorityHigh && p.Priority != PriorityUrgent {
		return ErrValidation
	}
	if p.PlanID != nil && *p.PlanID != "" && !identifierPattern.MatchString(*p.PlanID) {
		return ErrValidation
	}
	if p.Schedule == nil {
		if p.ScheduleState != nil || p.MaxRunSeconds != nil {
			return ErrValidation
		}
		return nil
	}
	if p.ScheduleState == nil || p.MaxRunSeconds == nil || (*p.ScheduleState != ScheduleEnabled && *p.ScheduleState != SchedulePaused) || *p.MaxRunSeconds < MinRunSeconds || *p.MaxRunSeconds > MaxRunSeconds {
		return ErrValidation
	}
	return p.Schedule.Validate()
}

func (p RunProjection) Validate() error {
	if !identifierPattern.MatchString(p.ID) || !identifierPattern.MatchString(p.GoalID) || p.GoalVersion < 1 || p.AttemptNo < 1 || p.Version < 1 {
		return ErrValidation
	}
	if p.Trigger != TriggerChat && p.Trigger != TriggerPlan && p.Trigger != TriggerSchedule && p.Trigger != TriggerManual {
		return ErrValidation
	}
	if p.Phase != PhasePlanning && p.Phase != PhasePreparing && p.Phase != PhaseRunning && p.Phase != PhaseNeedsHuman && p.Phase != PhaseReview && p.Phase != PhaseSettled {
		return ErrValidation
	}
	if (p.Phase == PhaseSettled) != (p.Outcome != nil) || !validOutcome(p.Outcome) {
		return ErrValidation
	}
	if (p.Phase == PhaseSettled) != (p.EndedAt != nil) {
		return ErrValidation
	}
	if (p.Trigger == TriggerSchedule) != (p.ScheduledFor != nil) {
		return ErrValidation
	}
	if p.StartedAt != nil && p.EndedAt != nil && p.EndedAt.Before(*p.StartedAt) {
		return ErrValidation
	}
	return nil
}

// Normalized returns the only prose that may enter the team projection. This
// is a server-side backstop for desktop redaction, not a substitute for it.
func (p RunProjection) Normalized() RunProjection {
	p.ProgressSummary = sanitizeProgressSummary(p.ProgressSummary)
	return p
}

func validOutcome(outcome *Outcome) bool {
	if outcome == nil {
		return true
	}
	return *outcome == OutcomeSucceeded || *outcome == OutcomeFailed || *outcome == OutcomeStopped || *outcome == OutcomeTimeLimitExceeded
}
