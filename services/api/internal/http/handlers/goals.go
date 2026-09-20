package handlers

import (
	"errors"
	"net/http"

	"github.com/exec/api/internal/cloudrepos"
	"github.com/exec/api/internal/goals"
	authmw "github.com/exec/api/internal/http/middleware"
	"github.com/go-chi/chi/v5"
)

// Goals adapts the safe cloud projection boundary to HTTP. It cannot start or
// modify local execution: every write is a complete versioned device snapshot.
type Goals struct{ Service *goals.Service }

const maxGoalRequestBytes = 64 << 10

type goalScheduleBody struct {
	LocalTime string `json:"localTime"`
	Weekdays  int    `json:"weekdays"`
	Timezone  string `json:"timezone"`
}

type putGoalRequest struct {
	CanonicalRemote  string            `json:"canonicalRemote"`
	RepositoryOrigin string            `json:"repositoryOrigin"`
	ProjectName      string            `json:"projectName"`
	Key              string            `json:"key"`
	Slug             string            `json:"slug"`
	Title            string            `json:"title"`
	Objective        string            `json:"objective"`
	Origin           string            `json:"origin"`
	PlanID           *string           `json:"planId"`
	Priority         string            `json:"priority"`
	Schedule         *goalScheduleBody `json:"schedule"`
	ScheduleState    *string           `json:"scheduleState"`
	MaxRunSeconds    *int              `json:"maxRunSeconds"`
	Deleted          bool              `json:"deleted"`
	Version          int64             `json:"version"`
}

type putGoalRunRequest struct {
	GoalVersion     int64   `json:"goalVersion"`
	Trigger         string  `json:"trigger"`
	Phase           string  `json:"phase"`
	ProgressSummary *string `json:"progressSummary"`
	Outcome         *string `json:"outcome"`
	AttemptNo       int64   `json:"attemptNo"`
	ScheduledFor    *string `json:"scheduledFor"`
	StartedAt       *string `json:"startedAt"`
	EndedAt         *string `json:"endedAt"`
	Version         int64   `json:"version"`
}

func (h *Goals) List(w http.ResponseWriter, r *http.Request) {
	auth, ok := authmw.Auth(r)
	if !ok {
		writeError(w, r, http.StatusUnauthorized, "unauthorized", "Authentication is required.")
		return
	}
	items, next, err := h.Service.ListGoals(r.Context(), auth.ActiveOrganizationID, auth.UserID, goals.ListFilter{
		CloudRepositoryID: r.URL.Query().Get("project"), Cursor: r.URL.Query().Get("cursor"), Limit: queryLimit(r),
	})
	if err != nil {
		writeGoalError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"goals": items, "nextCursor": next})
}

func (h *Goals) Get(w http.ResponseWriter, r *http.Request) {
	auth, ok := authmw.Auth(r)
	if !ok {
		writeError(w, r, http.StatusUnauthorized, "unauthorized", "Authentication is required.")
		return
	}
	goal, err := h.Service.GetGoal(r.Context(), auth.ActiveOrganizationID, auth.UserID, chi.URLParam(r, "goal_id"))
	if err != nil {
		writeGoalError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"goal": goal})
}

func (h *Goals) Put(w http.ResponseWriter, r *http.Request) {
	auth, ok := authmw.Auth(r)
	if !ok {
		writeError(w, r, http.StatusUnauthorized, "unauthorized", "Authentication is required.")
		return
	}
	var body putGoalRequest
	if err := decodeJSONLimit(w, r, &body, maxGoalRequestBytes); err != nil {
		if errors.Is(err, errRequestTooLarge) {
			writeError(w, r, http.StatusRequestEntityTooLarge, "goal_too_large", "That objective is longer than a Goal can hold. Shorten it and try again.")
			return
		}
		writeError(w, r, http.StatusBadRequest, "invalid_request", "That request could not be read.")
		return
	}
	projection := goals.GoalProjection{
		ID:      chi.URLParam(r, "goal_id"),
		Project: cloudrepos.Identity{CanonicalRemote: body.CanonicalRemote, Origin: body.RepositoryOrigin, DisplayName: body.ProjectName},
		Key:     body.Key, Slug: body.Slug, Title: body.Title, Objective: body.Objective,
		Origin: goals.Origin(body.Origin), PlanID: body.PlanID, Priority: goals.Priority(body.Priority),
		Version: body.Version, Deleted: body.Deleted,
	}
	if body.Schedule != nil {
		projection.Schedule = &goals.Schedule{LocalTime: body.Schedule.LocalTime, Weekdays: body.Schedule.Weekdays, Timezone: body.Schedule.Timezone}
	}
	if body.ScheduleState != nil {
		state := goals.ScheduleState(*body.ScheduleState)
		projection.ScheduleState = &state
	}
	projection.MaxRunSeconds = body.MaxRunSeconds
	goal, err := h.Service.PutGoal(r.Context(), auth.ActiveOrganizationID, auth.UserID, projection)
	if err != nil {
		writeGoalError(w, r, err)
		return
	}
	if goal == nil {
		writeJSON(w, http.StatusOK, map[string]any{"goal": nil, "deleted": true})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"goal": goal, "deleted": false})
}

func (h *Goals) ListRuns(w http.ResponseWriter, r *http.Request) {
	auth, ok := authmw.Auth(r)
	if !ok {
		writeError(w, r, http.StatusUnauthorized, "unauthorized", "Authentication is required.")
		return
	}
	items, next, err := h.Service.ListRuns(r.Context(), auth.ActiveOrganizationID, auth.UserID,
		chi.URLParam(r, "goal_id"), r.URL.Query().Get("cursor"), queryLimit(r))
	if err != nil {
		writeGoalError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"runs": items, "nextCursor": next})
}

func (h *Goals) PutRun(w http.ResponseWriter, r *http.Request) {
	auth, ok := authmw.Auth(r)
	if !ok {
		writeError(w, r, http.StatusUnauthorized, "unauthorized", "Authentication is required.")
		return
	}
	var body putGoalRunRequest
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_request", "That request could not be read.")
		return
	}
	scheduledFor, scheduledErr := optionalTime(body.ScheduledFor)
	startedAt, startedErr := optionalTime(body.StartedAt)
	endedAt, endedErr := optionalTime(body.EndedAt)
	if scheduledErr != nil || startedErr != nil || endedErr != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_request", "That request could not be read.")
		return
	}
	var outcome *goals.Outcome
	if body.Outcome != nil {
		value := goals.Outcome(*body.Outcome)
		outcome = &value
	}
	goalID := chi.URLParam(r, "goal_id")
	run, err := h.Service.PutRun(r.Context(), auth.ActiveOrganizationID, auth.UserID, goalID, goals.RunProjection{
		ID: chi.URLParam(r, "run_id"), GoalID: goalID, GoalVersion: body.GoalVersion, Trigger: goals.Trigger(body.Trigger),
		Phase: goals.Phase(body.Phase), ProgressSummary: body.ProgressSummary, Outcome: outcome, AttemptNo: body.AttemptNo, ScheduledFor: scheduledFor,
		StartedAt: startedAt, EndedAt: endedAt, Version: body.Version,
	})
	if err != nil {
		writeGoalRunError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"run": run})
}

func writeGoalError(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, goals.ErrNotFound):
		writeError(w, r, http.StatusNotFound, "goal_not_found", "That Goal is unavailable.")
	case errors.Is(err, goals.ErrIDTaken):
		writeError(w, r, http.StatusConflict, "goal_id_taken", "That Goal identifier is already in use.")
	case errors.Is(err, goals.ErrImmutable):
		writeError(w, r, http.StatusConflict, "goal_immutable", "A Goal cannot change its repository, key, slug, or origin.")
	case errors.Is(err, goals.ErrValidation):
		writeError(w, r, http.StatusBadRequest, "invalid_request", "That request could not be completed.")
	default:
		writeError(w, r, http.StatusInternalServerError, "internal", "The request could not be completed.")
	}
}

func writeGoalRunError(w http.ResponseWriter, r *http.Request, err error) {
	if errors.Is(err, goals.ErrImmutable) {
		writeError(w, r, http.StatusConflict, "run_immutable", "A Run cannot change its Goal version, attempt, trigger, or scheduled time.")
		return
	}
	writeGoalError(w, r, err)
}
