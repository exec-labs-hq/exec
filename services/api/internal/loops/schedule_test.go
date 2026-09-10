package loops

import (
	"testing"
	"time"
)

// The desktop calculates occurrences from the same fields this validates, so
// these are the numbers both implementations have to agree on. They are asserted
// here because a disagreement shows up as a Loop that silently never runs.
func TestShortestIntervalSeconds(t *testing.T) {
	const day = 24 * 60 * 60
	cases := []struct {
		name     string
		weekdays int
		want     int
	}{
		{"every day", AllWeekdays, day},
		{"mondays only", 0b000_0001, 7 * day},
		{"sundays only", 0b100_0000, 7 * day},
		{"weekdays", 0b001_1111, day},
		{"monday and thursday", 0b000_1001, 3 * day},
		// Monday and Sunday are adjacent across the week boundary; a calculation
		// that forgot to wrap would report six days here.
		{"monday and sunday", 0b100_0001, day},
		{"invalid empty mask", 0, 0},
		{"invalid out of range", AllWeekdays + 1, 0},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := ShortestIntervalSeconds(c.weekdays); got != c.want {
				t.Fatalf("ShortestIntervalSeconds(%07b) = %d, want %d", c.weekdays, got, c.want)
			}
		})
	}
}

func TestScheduleValidate(t *testing.T) {
	valid := Schedule{LocalTime: "09:30", Weekdays: AllWeekdays, Timezone: "America/New_York"}
	if err := valid.Validate(); err != nil {
		t.Fatalf("valid schedule rejected: %v", err)
	}
	rejected := map[string]Schedule{
		"hour out of range":   {LocalTime: "24:00", Weekdays: 1, Timezone: "UTC"},
		"minute out of range": {LocalTime: "09:60", Weekdays: 1, Timezone: "UTC"},
		"unpadded":            {LocalTime: "9:30", Weekdays: 1, Timezone: "UTC"},
		"no weekdays":         {LocalTime: "09:30", Weekdays: 0, Timezone: "UTC"},
		"too many weekdays":   {LocalTime: "09:30", Weekdays: 128, Timezone: "UTC"},
		"unknown zone":        {LocalTime: "09:30", Weekdays: 1, Timezone: "Mars/Olympus"},
		// "Local" resolves to whatever machine reads it, so one Loop would mean
		// different instants on the API server and on the person's Mac.
		"machine-relative zone": {LocalTime: "09:30", Weekdays: 1, Timezone: "Local"},
		"empty zone":            {LocalTime: "09:30", Weekdays: 1, Timezone: ""},
	}
	for name, schedule := range rejected {
		t.Run(name, func(t *testing.T) {
			if err := schedule.Validate(); err == nil {
				t.Fatalf("%+v was accepted", schedule)
			}
		})
	}
}

func TestLoopProjectionRejectsLimitThatOutlastsItsSchedule(t *testing.T) {
	// A daily Loop with a 24-hour limit can never produce a second Run: the first
	// one still holds the Loop's only active slot when the next occurrence is due.
	daily := func(maxRunSeconds int) LoopProjection {
		return LoopProjection{
			ID: "loop_1", Name: "Nightly", Objective: "Keep the tests green",
			Type: TypeScheduled, State: StateEnabled, Version: 1,
			Schedule:      &Schedule{LocalTime: "01:00", Weekdays: AllWeekdays, Timezone: "UTC"},
			MaxRunSeconds: maxRunSeconds,
		}
	}
	if err := daily(24 * 60 * 60).Validate(); err == nil {
		t.Fatal("a daily Loop with a 24 hour limit was accepted")
	}
	if err := daily(2 * 60 * 60).Validate(); err != nil {
		t.Fatalf("a daily Loop with a 2 hour limit was rejected: %v", err)
	}
}

func TestRunProjectionRejectsUnsafeOrInconsistentState(t *testing.T) {
	base := RunProjection{
		ID: "run_1", LoopID: "loop_1", DefinitionVersion: 1, Version: 1,
		TriggerKind: TriggerRunNow, Status: RunReady,
	}
	if err := base.Validate(); err != nil {
		t.Fatalf("valid projection rejected: %v", err)
	}

	prose := base
	prose.Status, prose.ReasonCode = RunBlocked, "could not open /Users/sam/code/acme"
	if err := prose.Validate(); err == nil {
		t.Fatal("a reason code containing a filesystem path was accepted")
	}

	finished := time.Now().UTC()
	unexplained := base
	unexplained.Status, unexplained.FinishedAt = RunFailed, &finished
	if err := unexplained.Validate(); err == nil {
		t.Fatal("a failed Run with no reason code was accepted")
	}

	explained := unexplained
	explained.ReasonCode = "project_unavailable"
	if err := explained.Validate(); err != nil {
		t.Fatalf("a failed Run with a reason code was rejected: %v", err)
	}

	// A terminal status and a finish time are the same fact; a summary that
	// carries one without the other renders as something untrue.
	dangling := base
	dangling.Status = RunStopped
	if err := dangling.Validate(); err == nil {
		t.Fatal("a stopped Run with no finish time was accepted")
	}

	// Only a scheduled occurrence has an instant, and it is that instant's
	// identity. A manual Run carrying one could collide with a real occurrence.
	misidentified := base
	misidentified.ScheduledFor = &finished
	if err := misidentified.Validate(); err == nil {
		t.Fatal("a manual Run claiming a scheduled instant was accepted")
	}
}
