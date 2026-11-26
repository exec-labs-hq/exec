package handlers

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	authmw "github.com/exec/api/internal/http/middleware"
	"github.com/exec/api/internal/organizations"
	"github.com/exec/api/internal/usage"
)

// OrganizationUsage serves organization-scoped usage. Ownership is taken from
// the verified active organization, never from the request body.
type OrganizationUsage struct {
	Repository    *usage.Repository
	Organizations *organizations.Service
}

// Record ingests a bounded batch of usage events owned by the active
// organization and the verified user.
func (h *OrganizationUsage) Record(w http.ResponseWriter, r *http.Request) {
	auth, ok := authmw.Auth(r)
	if !ok {
		writeError(w, r, http.StatusUnauthorized, "unauthorized", "Authentication is required.")
		return
	}
	// Ownership comes from the path, which membership middleware has already
	// authorized. It is deliberately not the currently active organization:
	// usage is stamped when the work happens and may synchronize long after the
	// person switched Workspaces.
	organizationID := chi.URLParam(r, "organization_id")
	if !organizations.ValidOrganizationID(organizationID) {
		writeError(w, r, http.StatusNotFound, "organization_not_found", "That workspace is unavailable.")
		return
	}
	var request usageEventsRequest
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256<<10))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&request); err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_request", "Usage data is invalid.")
		return
	}
	if err := decoder.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		writeError(w, r, http.StatusBadRequest, "invalid_request", "Usage data is invalid.")
		return
	}
	if len(request.Events) == 0 || len(request.Events) > maxUsageEvents {
		writeError(w, r, http.StatusBadRequest, "invalid_request", "Usage data is invalid.")
		return
	}
	for _, event := range request.Events {
		if !validRealtimeUsageEvent(event) {
			writeError(w, r, http.StatusBadRequest, "invalid_request", "Usage data is invalid.")
			return
		}
	}
	// The signed claim proves current membership, but the mirror row is the
	// foreign-key target and may still be catching up.
	if err := h.Organizations.EnsureMirror(r.Context(), organizationID); err != nil {
		writeFault(w, r, http.StatusServiceUnavailable, "usage_unavailable", "Usage could not be saved right now.", err)
		return
	}
	if err := h.Repository.RecordRealtimeForOrganization(r.Context(), organizationID, auth.UserID, request.Events); err != nil {
		writeFault(w, r, http.StatusServiceUnavailable, "usage_unavailable", "Usage could not be saved right now.", err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// Get aggregates usage for the active organization.
//
// A member may only read their own usage; an admin holding usage.read_all may
// read the whole organization. The scope is decided here from the verified
// role, never from a client parameter.
func (h *OrganizationUsage) Get(w http.ResponseWriter, r *http.Request) {
	auth, ok := authmw.Auth(r)
	if !ok {
		writeError(w, r, http.StatusUnauthorized, "unauthorized", "Authentication is required.")
		return
	}
	from, to, threadID, ok := usageRange(w, r)
	if !ok {
		return
	}
	scope := usage.Scope{OrganizationID: auth.ActiveOrganizationID, ThreadID: threadID}
	if !organizations.HasCapability(auth.ActiveOrganizationRole, organizations.CapabilityUsageReadAll) ||
		r.URL.Query().Get("scope") == "self" {
		scope.UserID = auth.UserID
	}
	summary, err := h.Repository.SummaryFor(r.Context(), scope, from, to, r.URL.Query().Get("group_by"))
	if errors.Is(err, usage.ErrInvalidQuery) {
		writeError(w, r, http.StatusBadRequest, "invalid_request", "Usage query is invalid.")
		return
	}
	if err != nil {
		writeFault(w, r, http.StatusServiceUnavailable, "usage_unavailable", "Usage could not be read right now.", err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"usage": summary})
}

// usageRange parses the shared bounded time window and optional thread filter.
func usageRange(w http.ResponseWriter, r *http.Request) (time.Time, time.Time, *uuid.UUID, bool) {
	to := time.Now().UTC()
	from := to.Add(-30 * 24 * time.Hour)
	var err error
	if raw := r.URL.Query().Get("to"); raw != "" {
		if to, err = time.Parse(time.RFC3339, raw); err != nil {
			writeError(w, r, http.StatusBadRequest, "invalid_request", "Usage time range is invalid.")
			return time.Time{}, time.Time{}, nil, false
		}
	}
	if raw := r.URL.Query().Get("from"); raw != "" {
		if from, err = time.Parse(time.RFC3339, raw); err != nil {
			writeError(w, r, http.StatusBadRequest, "invalid_request", "Usage time range is invalid.")
			return time.Time{}, time.Time{}, nil, false
		}
	}
	var threadID *uuid.UUID
	if raw := r.URL.Query().Get("thread_id"); raw != "" {
		parsed, parseErr := uuid.Parse(raw)
		if parseErr != nil {
			writeError(w, r, http.StatusBadRequest, "invalid_request", "Usage thread identifier is invalid.")
			return time.Time{}, time.Time{}, nil, false
		}
		threadID = &parsed
	}
	return from, to, threadID, true
}
