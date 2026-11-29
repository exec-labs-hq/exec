package runners

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"strings"

	authmw "github.com/exec/api/internal/http/middleware"
	"github.com/exec/api/internal/metrics"
	"github.com/exec/api/internal/observability"
	"github.com/go-chi/chi/v5"
)

const maxRunnerRequestBytes = 8 << 10

// Handler serves owner enrollment management and runner PoP claim/renew/status endpoints.
type Handler struct {
	Service *Service
	Metrics *metrics.Registry
}

func NewHandler(service *Service, recorder ...*metrics.Registry) *Handler {
	var m *metrics.Registry
	if len(recorder) > 0 {
		m = recorder[0]
	}
	return &Handler{Service: service, Metrics: m}
}

func (h *Handler) CreateEnrollment(w http.ResponseWriter, r *http.Request) {
	auth, ok := requireClerkOwner(w, r)
	if !ok {
		h.recordMetric("enroll", "unauthorized")
		return
	}
	var req CreateEnrollmentRequest
	if !decodeBoundedJSON(w, r, &req, false) {
		h.recordMetric("enroll", "invalid")
		return
	}
	res, err := h.Service.CreateEnrollment(r.Context(), auth.UserID, auth.ActiveOrganizationID, req)
	if err != nil {
		h.recordMetric("enroll", metricOutcome(err))
		h.writeServiceError(w, r, "runner enrollment creation failed", "", err)
		return
	}
	h.recordMetric("enroll", "ok")
	writeJSON(w, http.StatusCreated, res)
}

func (h *Handler) ListEnrollments(w http.ResponseWriter, r *http.Request) {
	auth, ok := requireClerkOwner(w, r)
	if !ok {
		return
	}
	items, err := h.Service.ListEnrollments(r.Context(), auth.UserID)
	if err != nil {
		h.writeServiceError(w, r, "runner enrollment list failed", "", err)
		return
	}
	if items == nil {
		items = []EnrollmentSummary{}
	}
	writeJSON(w, http.StatusOK, ListEnrollmentsResponse{Enrollments: items})
}

func (h *Handler) RevokeEnrollment(w http.ResponseWriter, r *http.Request) {
	auth, ok := requireClerkOwner(w, r)
	if !ok {
		h.recordMetric("revoke", "unauthorized")
		return
	}
	var req RevokeEnrollmentRequest
	if !decodeBoundedJSON(w, r, &req, true) {
		h.recordMetric("revoke", "invalid")
		return
	}
	enrollmentID := chi.URLParam(r, "enrollment_id")
	res, err := h.Service.RevokeEnrollment(r.Context(), auth.UserID, enrollmentID, req.Reason)
	if err != nil {
		h.recordMetric("revoke", metricOutcome(err))
		h.writeServiceError(w, r, "runner enrollment revoke failed", enrollmentID, err)
		return
	}
	h.recordMetric("revoke", "ok")
	writeJSON(w, http.StatusOK, res)
}

func (h *Handler) CreateChallenge(w http.ResponseWriter, r *http.Request) {
	var req CreateChallengeRequest
	if !decodeBoundedJSON(w, r, &req, false) {
		return
	}
	res, err := h.Service.CreateChallenge(r.Context(), req)
	if errors.Is(err, ErrConflict) {
		slog.WarnContext(r.Context(), "runner challenge capacity reached", "enrollment_id", safeLogEnrollmentID(req.EnrollmentID))
		writeRunnerError(w, r, http.StatusConflict, "runner_challenge_limit", "Wait for an existing runner challenge to expire before trying again.", true)
		return
	}
	if err != nil {
		h.writeServiceError(w, r, "runner challenge creation failed", req.EnrollmentID, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (h *Handler) Claim(w http.ResponseWriter, r *http.Request) {
	var req ClaimRequest
	if !decodeBoundedJSON(w, r, &req, false) {
		h.recordMetric("claim", "invalid")
		return
	}
	res, err := h.Service.Claim(r.Context(), req)
	if err != nil {
		h.recordMetric("claim", metricOutcome(err))
		h.writeServiceError(w, r, "runner claim failed", req.EnrollmentID, err)
		return
	}
	h.recordMetric("claim", "ok")
	writeJSON(w, http.StatusOK, res)
}

func (h *Handler) Renew(w http.ResponseWriter, r *http.Request) {
	var req RenewRequest
	if !decodeBoundedJSON(w, r, &req, false) {
		h.recordMetric("renew", "invalid")
		return
	}
	res, err := h.Service.Renew(r.Context(), req)
	if err != nil {
		h.recordMetric("renew", metricOutcome(err))
		h.writeServiceError(w, r, "runner lease renewal failed", req.EnrollmentID, err)
		return
	}
	h.recordMetric("renew", "ok")
	writeJSON(w, http.StatusOK, res)
}

func (h *Handler) Status(w http.ResponseWriter, r *http.Request) {
	token, ok := ExtractLeaseBearer(r.Header.Get("Authorization"))
	if !ok {
		slog.WarnContext(r.Context(), "runner status rejected", "reason", "missing_runner_lease")
		writeUnauthorized(w, r, "invalid_token")
		return
	}
	lease, err := h.Service.VerifyLease(r.Context(), token)
	if err != nil {
		h.writeServiceError(w, r, "runner status verification failed", "", err)
		return
	}
	_ = observability.WithScope(r.Context(), lease.UserID, lease.OrganizationID)
	writeJSON(w, http.StatusOK, StatusResponse{
		Active:             true,
		EnrollmentID:       lease.EnrollmentID,
		UserID:             lease.UserID,
		OrganizationID:     lease.RawOrganizationID,
		IdentityGeneration: lease.IdentityGeneration,
		ExpiresAtMs:        lease.ExpiresAt.UnixMilli(),
	})
}

func requireClerkOwner(w http.ResponseWriter, r *http.Request) (authmw.AuthContext, bool) {
	if _, isRunner := ExtractLeaseBearer(r.Header.Get("Authorization")); isRunner {
		slog.WarnContext(r.Context(), "owner endpoint rejected runner credential", "reason", "runner_token_forbidden")
		writeUnauthorized(w, r, "invalid_token")
		return authmw.AuthContext{}, false
	}
	auth, ok := authmw.Auth(r)
	if !ok {
		slog.WarnContext(r.Context(), "owner endpoint authentication missing", "reason", "unauthorized")
		writeUnauthorized(w, r, "unauthorized")
		return authmw.AuthContext{}, false
	}
	return auth, true
}

func (h *Handler) writeServiceError(w http.ResponseWriter, r *http.Request, opMsg, enrollmentID string, err error) {
	safeID := safeLogEnrollmentID(enrollmentID)
	switch {
	case errors.Is(err, ErrInvalidInput):
		writeRunnerError(w, r, http.StatusBadRequest, "invalid_request", "The request is not valid.", false)
	case errors.Is(err, ErrNotFound):
		slog.WarnContext(r.Context(), "runner enrollment not found", "enrollment_id", safeID)
		writeRunnerError(w, r, http.StatusNotFound, "not_found", "Enrollment not found.", false)
	case errors.Is(err, ErrRevoked):
		slog.WarnContext(r.Context(), "runner enrollment revoked", "enrollment_id", safeID)
		writeRunnerError(w, r, http.StatusForbidden, "runner_revoked", "The runner enrollment was revoked.", false)
	case errors.Is(err, ErrUnauthorized):
		slog.WarnContext(r.Context(), "runner authentication rejected", "enrollment_id", safeID, "reason", "unauthorized")
		writeUnauthorized(w, r, "unauthorized")
	default:
		slog.ErrorContext(r.Context(), opMsg, "enrollment_id", safeID, "error", err)
		writeRunnerError(w, r, http.StatusServiceUnavailable, "unavailable", "Service is temporarily unavailable.", true)
	}
}

func safeLogEnrollmentID(id string) string {
	trimmed := strings.TrimSpace(id)
	if strings.HasPrefix(trimmed, "enr_") && validIdentifier(trimmed) {
		return trimmed
	}
	return ""
}

func (h *Handler) recordMetric(action, outcome string) {
	if h != nil && outcome != "" {
		h.Metrics.Inc(metrics.APIRunnerEnrollmentsTotal, metrics.Labels{"action": action, "outcome": outcome})
	}
}

func metricOutcome(err error) string {
	switch {
	case errors.Is(err, ErrInvalidInput):
		return "invalid"
	case errors.Is(err, ErrRevoked):
		return "revoked"
	case errors.Is(err, ErrExpired):
		return "expired"
	case errors.Is(err, ErrConflict):
		return "conflict"
	case errors.Is(err, ErrUnauthorized), errors.Is(err, ErrNotFound):
		return "unauthorized"
	default:
		return ""
	}
}

func decodeBoundedJSON(w http.ResponseWriter, r *http.Request, dst any, allowEmpty bool) bool {
	r.Body = http.MaxBytesReader(w, r.Body, maxRunnerRequestBytes)
	raw, err := io.ReadAll(r.Body)
	var maxBytesErr *http.MaxBytesError
	if errors.As(err, &maxBytesErr) {
		writeRunnerError(w, r, http.StatusRequestEntityTooLarge, "request_too_large", "The request is too large.", false)
		return false
	}
	if err != nil || (len(bytes.TrimSpace(raw)) == 0 && !allowEmpty) {
		writeRunnerError(w, r, http.StatusBadRequest, "invalid_request", "The request is not valid JSON for this endpoint.", false)
		return false
	}
	if len(bytes.TrimSpace(raw)) == 0 {
		return true
	}
	if !strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") {
		writeRunnerError(w, r, http.StatusBadRequest, "invalid_request", "The request is not valid JSON for this endpoint.", false)
		return false
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	var trailing any
	if err := dec.Decode(dst); err != nil || !errors.Is(dec.Decode(&trailing), io.EOF) {
		writeRunnerError(w, r, http.StatusBadRequest, "invalid_request", "The request is not valid JSON for this endpoint.", false)
		return false
	}
	return true
}
