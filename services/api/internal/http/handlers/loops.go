package handlers

import (
	"errors"
	"net/http"
	"strconv"
	"time"

	"github.com/exec/api/internal/cloudrepos"
	authmw "github.com/exec/api/internal/http/middleware"
	"github.com/exec/api/internal/loops"
	"github.com/go-chi/chi/v5"
)

// Loops adapts HTTP to the Loops service. It holds no policy and no SQL: it
// validates shapes, resolves the verified actor and organization, and renders
// the JSON contract. React never calls this directly; the desktop's Rust cloud
// client does.
//
// Every write is a PUT of complete state. There is no create-then-patch pair,
// because the sender is a device publishing what it already decided, and a
// projection that can only be repeated is a projection that cannot half-apply.
type Loops struct{ Service *loops.Service }

// maxLoopRequestBytes bounds a Loop write. The objective alone may be 16 KiB by
// the domain, so the default request bound would refuse a perfectly legal Loop
// with a message about unreadable JSON.
const maxLoopRequestBytes = 64 << 10

type scheduleBody struct {
	LocalTime string `json:"localTime"`
	Weekdays  int    `json:"weekdays"`
	Timezone  string `json:"timezone"`
}

type putLoopRequest struct {
	CanonicalRemote  string        `json:"canonicalRemote"`
	RepositoryOrigin string        `json:"repositoryOrigin"`
	ProjectName      string        `json:"projectName"`
	Name             string        `json:"name"`
	Objective        string        `json:"objective"`
	Type             string        `json:"type"`
	State            string        `json:"state"`
	Schedule         *scheduleBody `json:"schedule"`
	MaxRunSeconds    int           `json:"maxRunSeconds"`
	Version          int64         `json:"version"`
	Deleted          bool          `json:"deleted"`
}

type putRunRequest struct {
	DefinitionVersion int64   `json:"definitionVersion"`
	TriggerKind       string  `json:"triggerKind"`
	Status            string  `json:"status"`
	ReasonCode        string  `json:"reasonCode"`
	ScheduledFor      *string `json:"scheduledFor"`
	StartedAt         *string `json:"startedAt"`
	FinishedAt        *string `json:"finishedAt"`
	Version           int64   `json:"version"`
}

// List returns the organization's Loops index.
func (h *Loops) List(w http.ResponseWriter, r *http.Request) {
	auth, ok := authmw.Auth(r)
	if !ok {
		writeError(w, r, http.StatusUnauthorized, "unauthorized", "Authentication is required.")
		return
	}
	items, next, err := h.Service.ListLoops(r.Context(), auth.ActiveOrganizationID, auth.UserID, loops.ListFilter{
		CloudRepositoryID: r.URL.Query().Get("project"),
		Cursor:            r.URL.Query().Get("cursor"),
		Limit:             queryLimit(r),
	})
	if err != nil {
		writeLoopError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"loops": items, "nextCursor": next})
}

// Get returns one Loop with its latest Run.
func (h *Loops) Get(w http.ResponseWriter, r *http.Request) {
	auth, ok := authmw.Auth(r)
	if !ok {
		writeError(w, r, http.StatusUnauthorized, "unauthorized", "Authentication is required.")
		return
	}
	loop, err := h.Service.GetLoop(r.Context(), auth.ActiveOrganizationID, auth.UserID, chi.URLParam(r, "loop_id"))
	if err != nil {
		writeLoopError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"loop": loop})
}

// Put applies a definition projection. Owner only, and version monotonic.
func (h *Loops) Put(w http.ResponseWriter, r *http.Request) {
	auth, ok := authmw.Auth(r)
	if !ok {
		writeError(w, r, http.StatusUnauthorized, "unauthorized", "Authentication is required.")
		return
	}
	var body putLoopRequest
	if err := decodeJSONLimit(w, r, &body, maxLoopRequestBytes); err != nil {
		if errors.Is(err, errRequestTooLarge) {
			writeError(w, r, http.StatusRequestEntityTooLarge, "loop_too_large",
				"That objective is longer than a Loop can hold. Shorten it and try again.")
			return
		}
		writeError(w, r, http.StatusBadRequest, "invalid_request", "That request could not be read.")
		return
	}
	projection := loops.LoopProjection{
		ID: chi.URLParam(r, "loop_id"),
		Project: cloudrepos.Identity{
			CanonicalRemote: body.CanonicalRemote,
			Origin:          body.RepositoryOrigin,
			DisplayName:     body.ProjectName,
		},
		Name:          body.Name,
		Objective:     body.Objective,
		Type:          loops.Type(body.Type),
		State:         loops.State(body.State),
		MaxRunSeconds: body.MaxRunSeconds,
		Version:       body.Version,
		Deleted:       body.Deleted,
	}
	if body.Schedule != nil {
		projection.Schedule = &loops.Schedule{
			LocalTime: body.Schedule.LocalTime,
			Weekdays:  body.Schedule.Weekdays,
			Timezone:  body.Schedule.Timezone,
		}
	}
	loop, err := h.Service.PutLoop(r.Context(), auth.ActiveOrganizationID, auth.UserID, projection)
	if err != nil {
		writeLoopError(w, r, err)
		return
	}
	if loop == nil {
		writeJSON(w, http.StatusOK, map[string]any{"loop": nil, "deleted": true})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"loop": loop, "deleted": false})
}

// ListRuns returns one Loop's Run history.
func (h *Loops) ListRuns(w http.ResponseWriter, r *http.Request) {
	auth, ok := authmw.Auth(r)
	if !ok {
		writeError(w, r, http.StatusUnauthorized, "unauthorized", "Authentication is required.")
		return
	}
	items, next, err := h.Service.ListRuns(r.Context(), auth.ActiveOrganizationID, auth.UserID,
		chi.URLParam(r, "loop_id"), r.URL.Query().Get("cursor"), queryLimit(r))
	if err != nil {
		writeLoopError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"runs": items, "nextCursor": next})
}

// PutRun applies a Run summary projection. Owner only, and version monotonic.
func (h *Loops) PutRun(w http.ResponseWriter, r *http.Request) {
	auth, ok := authmw.Auth(r)
	if !ok {
		writeError(w, r, http.StatusUnauthorized, "unauthorized", "Authentication is required.")
		return
	}
	var body putRunRequest
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_request", "That request could not be read.")
		return
	}
	loopID := chi.URLParam(r, "loop_id")
	scheduledFor, err := optionalTime(body.ScheduledFor)
	startedAt, startErr := optionalTime(body.StartedAt)
	finishedAt, finishErr := optionalTime(body.FinishedAt)
	if err != nil || startErr != nil || finishErr != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_request", "That request could not be read.")
		return
	}
	run, err := h.Service.PutRun(r.Context(), auth.ActiveOrganizationID, auth.UserID, loopID, loops.RunProjection{
		ID:                chi.URLParam(r, "run_id"),
		LoopID:            loopID,
		DefinitionVersion: body.DefinitionVersion,
		TriggerKind:       loops.TriggerKind(body.TriggerKind),
		Status:            loops.RunStatus(body.Status),
		ReasonCode:        body.ReasonCode,
		ScheduledFor:      scheduledFor,
		StartedAt:         startedAt,
		FinishedAt:        finishedAt,
		Version:           body.Version,
	})
	if err != nil {
		writeLoopError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"run": run})
}

// optionalTime parses an absent-or-RFC3339 timestamp. A present but unparseable
// value is an error rather than a silent null, because a summary that drops the
// time a Run finished still renders, just untruthfully.
func optionalTime(raw *string) (*time.Time, error) {
	if raw == nil || *raw == "" {
		return nil, nil
	}
	parsed, err := time.Parse(time.RFC3339, *raw)
	if err != nil {
		return nil, err
	}
	utc := parsed.UTC()
	return &utc, nil
}

func queryLimit(r *http.Request) int {
	raw := r.URL.Query().Get("limit")
	if raw == "" {
		return 0
	}
	limit, err := strconv.Atoi(raw)
	if err != nil {
		return 0
	}
	return limit
}

func writeLoopError(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, loops.ErrNotFound):
		writeError(w, r, http.StatusNotFound, "loop_not_found", "That Loop is unavailable.")
	case errors.Is(err, loops.ErrForbidden):
		writeError(w, r, http.StatusForbidden, "loop_forbidden", "You do not have access to that Loop.")
	case errors.Is(err, loops.ErrIDTaken):
		// Deliberately says nothing about the record that holds the identifier.
		writeError(w, r, http.StatusConflict, "loop_id_taken", "That Loop identifier is already in use.")
	case errors.Is(err, loops.ErrImmutable):
		writeError(w, r, http.StatusConflict, "loop_immutable", "A Loop cannot change its Project or its type.")
	case errors.Is(err, loops.ErrValidation):
		writeError(w, r, http.StatusBadRequest, "invalid_request", "That request could not be completed.")
	default:
		writeError(w, r, http.StatusInternalServerError, "internal", "The request could not be completed.")
	}
}
