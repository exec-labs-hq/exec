package goals

import (
	"testing"

	"github.com/exec/api/internal/cloudrepos"
)

func TestGoalProjectionAcceptsKanbanPlanOrigin(t *testing.T) {
	projection := GoalProjection{
		ID: "goal_1",
		Project: cloudrepos.Identity{
			CanonicalRemote: "github.com/acme/exec",
			Origin:          cloudrepos.OriginRemote,
		},
		Key: "EXE-1", Slug: "retire-plans", Title: "Retire Plans", Origin: OriginPlan,
		Priority: PriorityNone, Version: 1,
	}
	if err := projection.Validate(); err != nil {
		t.Fatalf("Kanban plan origin error = %v", err)
	}
}

func TestRunProjectionAcceptsKanbanPlanTrigger(t *testing.T) {
	projection := RunProjection{
		ID: "run_1", GoalID: "goal_1", GoalVersion: 1, AttemptNo: 1,
		Trigger: TriggerPlan, Phase: PhasePlanning, Version: 1,
	}
	if err := projection.Validate(); err != nil {
		t.Fatalf("Kanban plan trigger error = %v", err)
	}
}
