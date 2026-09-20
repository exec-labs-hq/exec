package goals

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

// T-21: a teammate receives only the durable team summary. Local execution
// detail must stay absent even if a future caller expands its internal state.
func TestTeammatePayloadHasNoLocalFields(t *testing.T) {
	now := time.Date(2026, time.September, 19, 12, 0, 0, 0, time.UTC)
	unsafeSummary := "Inspect /Users/sam/exec/worktrees/review-42 in worktree review-42 before continuing."
	run := redactRun(RunProjection{
		ID: "run_1", GoalID: "goal_1", GoalVersion: 3, AttemptNo: 2,
		Trigger: TriggerChat, Phase: PhaseRunning, Version: 5, ProgressSummary: &unsafeSummary,
	}, "org_1", now, now)
	payload, err := json.Marshal(Goal{
		ID: "goal_1", Plan: &PlanReference{ID: "plan_1", Title: "Review rollout"}, LatestRun: &run,
	})
	if err != nil {
		t.Fatal(err)
	}
	text := string(payload)
	for _, localField := range []string{
		"workerCount", "working", "queued", "stalled", "threadId", "conversationId",
		"worktree", "review-42", "/users/sam", "mailbox", "journal", "terminal", "continue",
	} {
		if strings.Contains(strings.ToLower(text), strings.ToLower(localField)) {
			t.Fatalf("teammate payload leaked local field %q: %s", localField, text)
		}
	}
	var response map[string]any
	if err := json.Unmarshal(payload, &response); err != nil {
		t.Fatal(err)
	}
	latestRun, ok := response["latestRun"].(map[string]any)
	if !ok || latestRun["phase"] != string(PhaseRunning) || latestRun["attemptNo"] != float64(2) {
		t.Fatalf("safe run projection lost a team field: %v", response)
	}
	if summary, ok := latestRun["progressSummary"].(string); !ok || summary == "" {
		t.Fatalf("safe run projection lost progress summary: %v", response)
	}
	plan, ok := response["plan"].(map[string]any)
	if !ok || plan["id"] != "plan_1" || plan["title"] != "Review rollout" {
		t.Fatalf("safe Goal projection lost Plan reference: %v", response)
	}

	emptyPayload, err := json.Marshal(Goal{LatestRun: &RunSummary{}})
	if err != nil {
		t.Fatal(err)
	}
	var emptyResponse map[string]any
	if err := json.Unmarshal(emptyPayload, &emptyResponse); err != nil {
		t.Fatal(err)
	}
	if plan, exists := emptyResponse["plan"]; !exists || plan != nil {
		t.Fatalf("missing Plan must project as null: %v", emptyResponse)
	}
	emptyRun, ok := emptyResponse["latestRun"].(map[string]any)
	if !ok || emptyRun["progressSummary"] != nil {
		t.Fatalf("missing progress must project as null: %v", emptyResponse)
	}
}
