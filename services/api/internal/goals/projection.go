package goals

import (
	"regexp"
	"strings"
	"time"
)

const maxProgressSummaryRunes = 280

var (
	absolutePathPattern      = regexp.MustCompile(`(^|[\s"'(\[=:{])(?:/|~[/\\]|[A-Za-z]:[/\\])[^\s"'<>\)\],;]*`)
	worktreeReferencePattern = regexp.MustCompile(`(?i)\bworktree(?:[_\s-]*(?:name|path))?\b(?:\s*[:=]\s*|\s+)(?:["'\x60])?[^\s,;\)\]}]+`)
)

func sanitizeProgressSummary(value *string) *string {
	if value == nil {
		return nil
	}
	summary := absolutePathPattern.ReplaceAllString(*value, "${1}[local path]")
	summary = worktreeReferencePattern.ReplaceAllString(summary, "local workspace")
	summary = strings.Join(strings.Fields(summary), " ")
	if summary == "" {
		return nil
	}
	runes := []rune(summary)
	if len(runes) > maxProgressSummaryRunes {
		summary = string(runes[:maxProgressSummaryRunes])
	}
	return &summary
}

// redactRun is the only conversion from a device projection to a team payload.
// Keeping it narrow prevents local execution detail from becoming visible when
// the board later gains new local fields.
func redactRun(projection RunProjection, organizationID string, projectedAt, createdAt time.Time) RunSummary {
	return RunSummary{
		ID:              projection.ID,
		OrganizationID:  organizationID,
		GoalID:          projection.GoalID,
		GoalVersion:     projection.GoalVersion,
		AttemptNo:       projection.AttemptNo,
		Trigger:         projection.Trigger,
		Phase:           projection.Phase,
		ProgressSummary: sanitizeProgressSummary(projection.ProgressSummary),
		Outcome:         projection.Outcome,
		ScheduledFor:    projection.ScheduledFor,
		StartedAt:       projection.StartedAt,
		EndedAt:         projection.EndedAt,
		Version:         projection.Version,
		ProjectedAt:     projectedAt,
		CreatedAt:       createdAt,
	}
}
