// Package goals owns the organization-scoped, read-only projection of Goals
// and their Runs. A device publishes completed, versioned snapshots; this
// package never admits, starts, stops, or continues local execution.
package goals

import (
	"errors"
	"time"

	"github.com/exec/api/internal/cloudrepos"
)

var (
	ErrNotFound   = errors.New("goal not found")
	ErrValidation = errors.New("validation")
	ErrIDTaken    = errors.New("identifier already in use")
	ErrImmutable  = errors.New("immutable field changed")
)

type Origin string

const (
	OriginChat     Origin = "chat"
	OriginPlan     Origin = "plan"
	OriginSchedule Origin = "schedule"
)

type Priority string

const (
	PriorityNone   Priority = "none"
	PriorityLow    Priority = "low"
	PriorityMedium Priority = "medium"
	PriorityHigh   Priority = "high"
	PriorityUrgent Priority = "urgent"
)

type Trigger string

const (
	TriggerChat     Trigger = "chat"
	TriggerPlan     Trigger = "plan"
	TriggerSchedule Trigger = "schedule"
	TriggerManual   Trigger = "manual"
)

type Phase string

const (
	PhasePlanning   Phase = "planning"
	PhasePreparing  Phase = "preparing"
	PhaseRunning    Phase = "running"
	PhaseNeedsHuman Phase = "needs_human"
	PhaseReview     Phase = "review"
	PhaseSettled    Phase = "settled"
)

type Outcome string

const (
	OutcomeSucceeded         Outcome = "succeeded"
	OutcomeFailed            Outcome = "failed"
	OutcomeStopped           Outcome = "stopped"
	OutcomeTimeLimitExceeded Outcome = "time_limit_exceeded"
)

type ScheduleState string

const (
	ScheduleEnabled ScheduleState = "enabled"
	SchedulePaused  ScheduleState = "paused"
)

// Schedule is the safe, stable recurrence a teammate can inspect. It carries
// no cursor or local availability state, both of which are device-only facts.
type Schedule struct {
	LocalTime string `json:"localTime"`
	Weekdays  int    `json:"weekdays"`
	Timezone  string `json:"timezone"`
}

// Goal is the shareable view of a Goal. Local execution fields are structurally
// absent so a response cannot expose them by accident.
type Goal struct {
	ID                string         `json:"id"`
	OrganizationID    string         `json:"organizationId"`
	CloudRepositoryID string         `json:"cloudRepositoryId"`
	OwnerUserID       string         `json:"ownerUserId"`
	Key               string         `json:"key"`
	Slug              string         `json:"slug"`
	Title             string         `json:"title"`
	Objective         string         `json:"objective"`
	Origin            Origin         `json:"origin"`
	PlanID            *string        `json:"planId,omitempty"`
	Plan              *PlanReference `json:"plan"`
	Priority          Priority       `json:"priority"`
	Schedule          *Schedule      `json:"schedule,omitempty"`
	ScheduleState     *ScheduleState `json:"scheduleState,omitempty"`
	MaxRunSeconds     *int           `json:"maxRunSeconds,omitempty"`
	Version           int64          `json:"version"`
	CreatedAt         time.Time      `json:"createdAt"`
	UpdatedAt         time.Time      `json:"updatedAt"`

	RepositoryName   string      `json:"repositoryName"`
	CanonicalRemote  string      `json:"canonicalRemote"`
	RepositoryOrigin string      `json:"repositoryOrigin"`
	LatestRun        *RunSummary `json:"latestRun,omitempty"`
}

// PlanReference links a Goal to the existing organization Plan record. It is
// deliberately only identity and title, never a copied document or activity.
type PlanReference struct {
	ID    string `json:"id"`
	Title string `json:"title"`
}

// RunSummary is the safe team view of an execution attempt. The absence of
// worker, mailbox, journal, and Continue fields is intentional and tested.
type RunSummary struct {
	ID              string     `json:"id"`
	OrganizationID  string     `json:"organizationId"`
	GoalID          string     `json:"goalId"`
	GoalVersion     int64      `json:"goalVersion"`
	AttemptNo       int64      `json:"attemptNo"`
	Trigger         Trigger    `json:"trigger"`
	Phase           Phase      `json:"phase"`
	ProgressSummary *string    `json:"progressSummary"`
	Outcome         *Outcome   `json:"outcome,omitempty"`
	ScheduledFor    *time.Time `json:"scheduledFor,omitempty"`
	StartedAt       *time.Time `json:"startedAt,omitempty"`
	EndedAt         *time.Time `json:"endedAt,omitempty"`
	Version         int64      `json:"version"`
	ProjectedAt     time.Time  `json:"projectedAt"`
	CreatedAt       time.Time  `json:"createdAt"`
}

// GoalProjection is one complete Goal snapshot from its owning device.
type GoalProjection struct {
	ID            string
	Project       cloudrepos.Identity
	Key           string
	Slug          string
	Title         string
	Objective     string
	Origin        Origin
	PlanID        *string
	Priority      Priority
	Schedule      *Schedule
	ScheduleState *ScheduleState
	MaxRunSeconds *int
	Version       int64
	Deleted       bool
}

// RunProjection is one complete Run summary from an owning device.
type RunProjection struct {
	ID              string
	GoalID          string
	GoalVersion     int64
	AttemptNo       int64
	Trigger         Trigger
	Phase           Phase
	ProgressSummary *string
	Outcome         *Outcome
	ScheduledFor    *time.Time
	StartedAt       *time.Time
	EndedAt         *time.Time
	Version         int64
}

type ListFilter struct {
	CloudRepositoryID string
	Cursor            string
	Limit             int
}

const (
	DefaultPageSize = 50
	MaxPageSize     = 100
)
