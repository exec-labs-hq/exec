package handlers

import (
	"errors"
	"net/http"

	authmw "github.com/exec/api/internal/http/middleware"
	"github.com/exec/api/internal/orchestration"
	"github.com/go-chi/chi/v5"
)

// Orchestration adapts HTTP to the orchestration service. It holds no policy and
// no SQL: it resolves the verified organization, validates shapes, and renders
// the JSON contract. React never calls this directly; the desktop's Rust cloud
// client does.
//
// This is organization configuration, authoritative here: the cloud owns
// it, not a device. So these are ordinary CRUD routes.
type Orchestration struct{ Service *orchestration.Service }

const maxOrchestrationRequestBytes = 64 << 10

// GetSettings returns the organization's delegation settings, defaults included.
func (h *Orchestration) GetSettings(w http.ResponseWriter, r *http.Request) {
	orgID, ok := scopedOrg(w, r)
	if !ok {
		return
	}
	settings, err := h.Service.GetSettings(r.Context(), orgID)
	if err != nil {
		writeOrchestrationError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, settings)
}

// UpdateSettings replaces the organization's delegation settings.
func (h *Orchestration) UpdateSettings(w http.ResponseWriter, r *http.Request) {
	orgID, ok := scopedOrg(w, r)
	if !ok {
		return
	}
	var body orchestration.Settings
	if err := decodeJSONLimit(w, r, &body, maxOrchestrationRequestBytes); err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_request", "That settings change could not be read.")
		return
	}
	saved, err := h.Service.SaveSettings(r.Context(), orgID, body)
	if err != nil {
		writeOrchestrationError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, saved)
}

// ListRoles returns every role, built-ins seeded on first read.
func (h *Orchestration) ListRoles(w http.ResponseWriter, r *http.Request) {
	orgID, ok := scopedOrg(w, r)
	if !ok {
		return
	}
	roles, err := h.Service.ListRoles(r.Context(), orgID)
	if err != nil {
		writeOrchestrationError(w, r, err)
		return
	}
	if roles == nil {
		roles = []orchestration.Role{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"roles": roles})
}

// SaveRole creates or replaces one role.
func (h *Orchestration) SaveRole(w http.ResponseWriter, r *http.Request) {
	orgID, ok := scopedOrg(w, r)
	if !ok {
		return
	}
	var body orchestration.RoleInput
	if err := decodeJSONLimit(w, r, &body, maxOrchestrationRequestBytes); err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_request", "That role could not be read.")
		return
	}
	saved, err := h.Service.SaveRole(r.Context(), orgID, body)
	if err != nil {
		writeOrchestrationError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, saved)
}

// ListBuiltinRoleRoutes returns organization-owned candidate overrides for shipped roles.
func (h *Orchestration) ListBuiltinRoleRoutes(w http.ResponseWriter, r *http.Request) {
	orgID, ok := scopedOrg(w, r)
	if !ok {
		return
	}
	routes, err := h.Service.ListBuiltinRoleRoutes(r.Context(), orgID)
	if err != nil {
		writeOrchestrationError(w, r, err)
		return
	}
	if routes == nil {
		routes = []orchestration.BuiltinRoleRoute{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"routes": routes})
}

// SaveBuiltinRoleRoute replaces only the ordered route of a shipped role.
func (h *Orchestration) SaveBuiltinRoleRoute(w http.ResponseWriter, r *http.Request) {
	orgID, ok := scopedOrg(w, r)
	if !ok {
		return
	}
	var body struct {
		Candidates []orchestration.RoleCandidateInput `json:"candidates"`
	}
	if err := decodeJSONLimit(w, r, &body, maxOrchestrationRequestBytes); err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_request", "That coding-agent route could not be read.")
		return
	}
	saved, err := h.Service.SaveBuiltinRoleRoute(r.Context(), orgID, chi.URLParam(r, "role_id"), body.Candidates)
	if err != nil {
		writeOrchestrationError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, saved)
}

// DeleteRole removes a non-built-in role.
func (h *Orchestration) DeleteRole(w http.ResponseWriter, r *http.Request) {
	orgID, ok := scopedOrg(w, r)
	if !ok {
		return
	}
	if err := h.Service.DeleteRole(r.Context(), orgID, chi.URLParam(r, "role_id")); err != nil {
		writeOrchestrationError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// ListSkills returns the organization's authored skills. By default each skill
// carries its body, as every installed client expects. `?projection=summary`
// omits bodies; a skill's body is then read with GetSkill when it is needed.
func (h *Orchestration) ListSkills(w http.ResponseWriter, r *http.Request) {
	orgID, ok := scopedOrg(w, r)
	if !ok {
		return
	}
	var skills any
	var err error
	switch r.URL.Query().Get("projection") {
	case "":
		skills, err = h.Service.ListSkills(r.Context(), orgID)
	case "summary":
		skills, err = h.Service.ListSkillSummaries(r.Context(), orgID)
	default:
		writeError(w, r, http.StatusBadRequest, "invalid_request", "That skill view is not available.")
		return
	}
	if err != nil {
		writeOrchestrationError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"skills": skills})
}

// GetSkill returns one authored skill with its body.
func (h *Orchestration) GetSkill(w http.ResponseWriter, r *http.Request) {
	orgID, ok := scopedOrg(w, r)
	if !ok {
		return
	}
	skill, err := h.Service.GetSkill(r.Context(), orgID, chi.URLParam(r, "skill_id"))
	if err != nil {
		writeOrchestrationError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, skill)
}

// SaveSkill creates or replaces one authored skill.
func (h *Orchestration) SaveSkill(w http.ResponseWriter, r *http.Request) {
	orgID, ok := scopedOrg(w, r)
	if !ok {
		return
	}
	var body orchestration.SkillInput
	if err := decodeJSONLimit(w, r, &body, maxOrchestrationRequestBytes); err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_request", "That skill could not be read.")
		return
	}
	saved, err := h.Service.SaveSkill(r.Context(), orgID, body)
	if err != nil {
		writeOrchestrationError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, saved)
}

// DeleteSkill removes one authored skill.
func (h *Orchestration) DeleteSkill(w http.ResponseWriter, r *http.Request) {
	orgID, ok := scopedOrg(w, r)
	if !ok {
		return
	}
	if err := h.Service.DeleteSkill(r.Context(), orgID, chi.URLParam(r, "skill_id")); err != nil {
		writeOrchestrationError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// scopedOrg resolves the active organization the route middleware already
// verified, so a handler never trusts the path segment on its own.
func scopedOrg(w http.ResponseWriter, r *http.Request) (string, bool) {
	auth, ok := authmw.Auth(r)
	if !ok || auth.ActiveOrganizationID == "" {
		writeError(w, r, http.StatusUnauthorized, "unauthorized", "Authentication is required.")
		return "", false
	}
	return auth.ActiveOrganizationID, true
}

func writeOrchestrationError(w http.ResponseWriter, r *http.Request, err error) {
	var validation orchestration.ValidationError
	switch {
	case errors.As(err, &validation):
		writeError(w, r, http.StatusBadRequest, "invalid_request", validation.Error())
	case errors.Is(err, orchestration.ErrNotFound):
		writeError(w, r, http.StatusNotFound, "not_found", "That item is unavailable.")
	case errors.Is(err, orchestration.ErrConflict):
		writeError(w, r, http.StatusConflict, "conflict", "That name is already in use.")
	default:
		writeFault(w, r, http.StatusInternalServerError, "internal_error", "That action could not be completed.", err)
	}
}
