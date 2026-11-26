package handlers

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"

	authmw "github.com/exec/api/internal/http/middleware"
	"github.com/exec/api/internal/organizations"
	"github.com/go-chi/chi/v5"
)

// maxOrganizationRequestBytes bounds every organization request body. The
// largest legitimate payload is ten email addresses plus a key.
const maxOrganizationRequestBytes = 8 << 10

// Organizations adapts HTTP to the organization service. It contains no policy
// and no SQL: it validates shapes, resolves the verified actor, and renders the
// reviewed JSON contract.
type Organizations struct{ Service *organizations.Service }

// --- view types -------------------------------------------------------------

// organizationView is the only organization shape that crosses the boundary.
// Clerk metadata, mirror versions, and reconciliation fields stay server-side.
type organizationView struct {
	ID                 string   `json:"id"`
	Name               string   `json:"name"`
	Slug               string   `json:"slug"`
	ImageURL           string   `json:"image_url"`
	VerificationStatus string   `json:"verification_status"`
	Archived           bool     `json:"archived"`
	CurrentRole        string   `json:"current_role"`
	Capabilities       []string `json:"capabilities"`
}

type memberView struct {
	UserID      string `json:"user_id"`
	DisplayName string `json:"display_name"`
	Email       string `json:"email"`
	AvatarURL   string `json:"avatar_url"`
	Role        string `json:"role"`
	JoinedAt    int64  `json:"joined_at"`
}

type invitationView struct {
	ID        string `json:"id"`
	Email     string `json:"email"`
	Role      string `json:"role"`
	Status    string `json:"status"`
	CreatedAt int64  `json:"created_at"`
	ExpiresAt int64  `json:"expires_at,omitempty"`
}

type mutationView struct {
	OperationID string `json:"operation_id"`
	Status      string `json:"status"`
	Code        string `json:"code,omitempty"`
}

func viewOrganization(summary organizations.OrganizationSummary) organizationView {
	return organizationView{
		ID: summary.ID, Name: summary.Name, Slug: summary.Slug, ImageURL: summary.ImageURL,
		VerificationStatus: summary.VerificationStatus.String(),
		Archived:           summary.ArchivedAt != nil,
		CurrentRole:        string(summary.Role),
		Capabilities:       organizations.CapabilityStrings(organizations.CapabilitiesFor(string(summary.Role))),
	}
}

func viewOrganizations(summaries []organizations.OrganizationSummary) []organizationView {
	out := make([]organizationView, 0, len(summaries))
	for _, summary := range summaries {
		out = append(out, viewOrganization(summary))
	}
	return out
}

func viewInvitation(invitation organizations.Invitation) invitationView {
	view := invitationView{
		ID: invitation.ID, Email: invitation.Email, Role: string(invitation.Role),
		Status: invitation.Status.String(), CreatedAt: invitation.CreatedAt.UnixMilli(),
	}
	if invitation.ExpiresAt != nil {
		view.ExpiresAt = invitation.ExpiresAt.UnixMilli()
	}
	return view
}

// --- user-authenticated routes ----------------------------------------------

// Bootstrap resolves the desktop entry state. It is strictly read-only: a GET
// never creates an organization as a side effect.
func (h *Organizations) Bootstrap(w http.ResponseWriter, r *http.Request) {
	auth, ok := authmw.Auth(r)
	if !ok {
		writeError(w, r, http.StatusUnauthorized, "unauthorized", "Authentication is required.")
		return
	}
	result, err := h.Service.Bootstrap(r.Context(), auth.UserID, auth.ActiveOrganizationID)
	if err != nil {
		writeOrganizationError(w, r, err)
		return
	}
	body := map[string]any{
		"state":               string(result.State),
		"memberships":         viewOrganizations(result.Memberships),
		"pending_invitations": pendingInvitationViews(result.PendingInvitations),
	}
	if result.Active != nil {
		body["active_organization"] = viewOrganization(*result.Active)
	}
	if result.SuggestedName != "" {
		body["suggested_name"] = result.SuggestedName
	}
	writeJSON(w, http.StatusOK, body)
}

// pendingInvitationViews exposes only the organization a person was invited to.
// Inviter identity and invitation tokens are deliberately withheld.
func pendingInvitationViews(invitations []organizations.Invitation) []map[string]any {
	out := make([]map[string]any, 0, len(invitations))
	for _, invitation := range invitations {
		out = append(out, map[string]any{
			"id": invitation.ID, "organization_id": invitation.OrganizationID,
			"role": string(invitation.Role), "created_at": invitation.CreatedAt.UnixMilli(),
		})
	}
	return out
}

// List returns every organization the verified user belongs to.
func (h *Organizations) List(w http.ResponseWriter, r *http.Request) {
	auth, ok := authmw.Auth(r)
	if !ok {
		writeError(w, r, http.StatusUnauthorized, "unauthorized", "Authentication is required.")
		return
	}
	memberships, err := h.Service.Repository().MembershipsForUser(r.Context(), auth.UserID)
	if err != nil {
		writeOrganizationError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"memberships": viewOrganizations(memberships)})
}

type createOrganizationRequest struct {
	Name           string `json:"name"`
	IdempotencyKey string `json:"idempotency_key"`
}

// Create creates an organization and makes the verified actor its admin.
func (h *Organizations) Create(w http.ResponseWriter, r *http.Request) {
	auth, ok := authmw.Auth(r)
	if !ok {
		writeError(w, r, http.StatusUnauthorized, "unauthorized", "Authentication is required.")
		return
	}
	var request createOrganizationRequest
	if !decodeOrganizationRequest(w, r, &request) {
		return
	}
	result, err := h.Service.CreateOrganization(r.Context(), auth.UserID, request.Name, request.IdempotencyKey)
	if err != nil {
		writeOrganizationError(w, r, err)
		return
	}
	body := map[string]any{"operation": mutationView{
		OperationID: result.OperationID, Status: result.Status.String(), Code: result.SafeCode,
	}}
	if result.Organization != nil {
		body["organization"] = viewOrganization(*result.Organization)
		writeJSON(w, http.StatusOK, body)
		return
	}
	if result.Status == organizations.MutationFailed {
		writeOrganizationError(w, r, organizations.ErrForbidden)
		return
	}
	// 202 tells the client to poll the operation rather than resubmit, which is
	// what keeps an uncertain provider outcome from creating a duplicate.
	writeJSON(w, http.StatusAccepted, body)
}

// MutationStatus reports one operation's durable state to its owner.
func (h *Organizations) MutationStatus(w http.ResponseWriter, r *http.Request) {
	auth, ok := authmw.Auth(r)
	if !ok {
		writeError(w, r, http.StatusUnauthorized, "unauthorized", "Authentication is required.")
		return
	}
	mutation, err := h.Service.MutationStatus(r.Context(), auth.UserID, chi.URLParam(r, "operation_id"))
	if err != nil {
		writeOrganizationError(w, r, err)
		return
	}
	body := map[string]any{"operation": mutationView{
		OperationID: mutation.ID, Status: mutation.Status.String(), Code: mutation.SafeErrorCode,
	}}
	if mutation.Status == organizations.MutationSucceeded && mutation.OrganizationID != "" {
		if summary, err := h.summaryFor(r, mutation.OrganizationID, auth.UserID); err == nil {
			body["organization"] = viewOrganization(summary)
		}
	}
	writeJSON(w, http.StatusOK, body)
}

func (h *Organizations) summaryFor(r *http.Request, organizationID, userID string) (organizations.OrganizationSummary, error) {
	repository := h.Service.Repository()
	organization, err := repository.Organization(r.Context(), organizationID)
	if err != nil {
		return organizations.OrganizationSummary{}, err
	}
	membership, err := repository.Membership(r.Context(), organizationID, userID)
	if err != nil {
		return organizations.OrganizationSummary{}, err
	}
	return organizations.OrganizationSummary{Organization: organization, Role: membership.Role}, nil
}

// --- organization-scoped routes ---------------------------------------------

// Get returns the active organization with the caller's resolved capabilities.
func (h *Organizations) Get(w http.ResponseWriter, r *http.Request) {
	auth, organizationID, ok := scopedActor(w, r)
	if !ok {
		return
	}
	summary, err := h.summaryFor(r, organizationID, auth.UserID)
	if err != nil {
		writeOrganizationError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"organization": viewOrganization(summary)})
}

type updateOrganizationRequest struct {
	Name           string `json:"name"`
	IdempotencyKey string `json:"idempotency_key"`
}

// Update renames the active organization.
func (h *Organizations) Update(w http.ResponseWriter, r *http.Request) {
	auth, organizationID, ok := scopedActor(w, r)
	if !ok {
		return
	}
	var request updateOrganizationRequest
	if !decodeOrganizationRequest(w, r, &request) {
		return
	}
	organization, operation, err := h.Service.Rename(r.Context(), auth.UserID, organizationID, request.Name, request.IdempotencyKey)
	if writeMutationOutcome(w, r, operation, err, nil) {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"organization": viewOrganization(organizations.OrganizationSummary{
			Organization: organization, Role: organizations.Role(auth.ActiveOrganizationRole),
		}),
		"operation": mutationView{OperationID: operation.OperationID, Status: operation.Status.String()},
	})
}

// Archive marks the active organization archived.
func (h *Organizations) Archive(w http.ResponseWriter, r *http.Request) {
	auth, organizationID, ok := scopedActor(w, r)
	if !ok {
		return
	}
	organization, err := h.Service.Archive(r.Context(), auth.UserID, organizationID)
	if err != nil {
		writeOrganizationError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"organization": viewOrganization(organizations.OrganizationSummary{
			Organization: organization, Role: organizations.Role(auth.ActiveOrganizationRole),
		}),
	})
}

// ListMembers returns one bounded page of the member directory.
func (h *Organizations) ListMembers(w http.ResponseWriter, r *http.Request) {
	_, organizationID, ok := scopedActor(w, r)
	if !ok {
		return
	}
	cursor, limit, ok := pageParameters(w, r)
	if !ok {
		return
	}
	page, err := h.Service.Repository().Members(r.Context(), organizationID, cursor, limit)
	if err != nil {
		writeOrganizationError(w, r, err)
		return
	}
	members := make([]memberView, 0, len(page.Items))
	for _, item := range page.Items {
		members = append(members, memberView{
			UserID: item.UserID, DisplayName: item.DisplayName, Email: item.Email,
			AvatarURL: item.AvatarURL, Role: string(item.Role), JoinedAt: item.CreatedAt.UnixMilli(),
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"members": members, "next_cursor": page.NextCursor})
}

type updateMemberRequest struct {
	Role           string `json:"role"`
	IdempotencyKey string `json:"idempotency_key"`
}

// UpdateMember promotes or demotes a member.
func (h *Organizations) UpdateMember(w http.ResponseWriter, r *http.Request) {
	auth, organizationID, ok := scopedActor(w, r)
	if !ok {
		return
	}
	targetUserID := chi.URLParam(r, "user_id")
	if !organizations.ValidUserID(targetUserID) {
		writeOrganizationError(w, r, organizations.ErrMemberNotFound)
		return
	}
	var request updateMemberRequest
	if !decodeOrganizationRequest(w, r, &request) {
		return
	}
	_, operation, err := h.Service.UpdateMemberRole(r.Context(), auth.UserID, organizationID, targetUserID, request.Role, request.IdempotencyKey)
	if writeMutationOutcome(w, r, operation, err, nil) {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"operation": mutationView{OperationID: operation.OperationID, Status: operation.Status.String()},
	})
}

// RemoveMember removes a person from the active organization.
func (h *Organizations) RemoveMember(w http.ResponseWriter, r *http.Request) {
	auth, organizationID, ok := scopedActor(w, r)
	if !ok {
		return
	}
	targetUserID := chi.URLParam(r, "user_id")
	if !organizations.ValidUserID(targetUserID) {
		writeOrganizationError(w, r, organizations.ErrMemberNotFound)
		return
	}
	key := strings.TrimSpace(r.URL.Query().Get("idempotency_key"))
	operation, err := h.Service.RemoveMember(r.Context(), auth.UserID, organizationID, targetUserID, key)
	if writeMutationOutcome(w, r, operation, err, nil) {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"operation": mutationView{OperationID: operation.OperationID, Status: operation.Status.String()},
	})
}

// ListInvitations returns one bounded page of invitations.
func (h *Organizations) ListInvitations(w http.ResponseWriter, r *http.Request) {
	_, organizationID, ok := scopedActor(w, r)
	if !ok {
		return
	}
	cursor, limit, ok := pageParameters(w, r)
	if !ok {
		return
	}
	status := strings.TrimSpace(r.URL.Query().Get("status"))
	switch organizations.InvitationStatus(status) {
	case "", organizations.InvitationPending, organizations.InvitationAccepted,
		organizations.InvitationRevoked, organizations.InvitationExpired:
	default:
		writeError(w, r, http.StatusBadRequest, "invalid_request", "That filter is not supported.")
		return
	}
	page, err := h.Service.Repository().Invitations(r.Context(), organizationID, status, cursor, limit)
	if err != nil {
		writeOrganizationError(w, r, err)
		return
	}
	invitations := make([]invitationView, 0, len(page.Items))
	for _, item := range page.Items {
		invitations = append(invitations, viewInvitation(item))
	}
	writeJSON(w, http.StatusOK, map[string]any{"invitations": invitations, "next_cursor": page.NextCursor})
}

type inviteRequest struct {
	Emails         []string `json:"emails"`
	Role           string   `json:"role"`
	IdempotencyKey string   `json:"idempotency_key"`
}

// Invite creates one invitation per address and reports a per-email result, so
// a single duplicate address cannot hide other successful invitations.
func (h *Organizations) Invite(w http.ResponseWriter, r *http.Request) {
	auth, organizationID, ok := scopedActor(w, r)
	if !ok {
		return
	}
	var request inviteRequest
	if !decodeOrganizationRequest(w, r, &request) {
		return
	}
	results, operation, err := h.Service.Invite(r.Context(), auth.UserID, organizationID, request.Emails, request.Role, request.IdempotencyKey)
	if writeMutationOutcome(w, r, operation, err, map[string]any{"results": []map[string]any{}}) {
		return
	}
	invited := make([]map[string]any, 0, len(results))
	for _, result := range results {
		entry := map[string]any{"email": result.Email, "status": result.Status}
		if result.SafeCode != "" {
			entry["code"] = result.SafeCode
		}
		invited = append(invited, entry)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"results":   invited,
		"operation": mutationView{OperationID: operation.OperationID, Status: operation.Status.String()},
	})
}

type revokeInvitationRequest struct {
	IdempotencyKey string `json:"idempotency_key"`
}

// RevokeInvitation withdraws a pending invitation.
func (h *Organizations) RevokeInvitation(w http.ResponseWriter, r *http.Request) {
	auth, organizationID, ok := scopedActor(w, r)
	if !ok {
		return
	}
	invitationID := chi.URLParam(r, "invitation_id")
	var request revokeInvitationRequest
	if !decodeOrganizationRequest(w, r, &request) {
		return
	}
	operation, err := h.Service.RevokeInvitation(r.Context(), auth.UserID, organizationID, invitationID, request.IdempotencyKey)
	if writeMutationOutcome(w, r, operation, err, nil) {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"operation": mutationView{OperationID: operation.OperationID, Status: operation.Status.String()},
	})
}

// ListDomains returns mirrored company-domain records. Ownership verification
// is a separately approved phase; until it lands, records can only ever report
// an unverified state, and Exec never shows an official-company marker.
func (h *Organizations) ListDomains(w http.ResponseWriter, r *http.Request) {
	_, organizationID, ok := scopedActor(w, r)
	if !ok {
		return
	}
	domains, err := h.Service.Repository().Domains(r.Context(), organizationID)
	if err != nil {
		writeOrganizationError(w, r, err)
		return
	}
	views := make([]map[string]any, 0, len(domains))
	for _, domain := range domains {
		views = append(views, map[string]any{
			"id": domain.ID, "domain": domain.Domain,
			"ownership_status": domain.OwnershipStatus.String(),
			"enrollment_mode":  domain.EnrollmentMode,
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"domains": views})
}

// writeMutationOutcome renders a mutation result.
//
// An uncertain provider outcome is answered with 202 plus the operation ID so
// the client can poll it. It is deliberately not an error the client could
// interpret as "failed, try again", because retrying an unknown create is
// exactly how a duplicate workspace appears.
func writeMutationOutcome(w http.ResponseWriter, r *http.Request, operation organizations.MutationResult, err error, extra map[string]any) bool {
	if err == nil {
		return false
	}
	if !errors.Is(err, organizations.ErrMutationPending) {
		writeOrganizationError(w, r, err)
		return true
	}
	body := map[string]any{"operation": mutationView{
		OperationID: operation.OperationID, Status: organizations.MutationReconciling.String(),
	}}
	for key, value := range extra {
		body[key] = value
	}
	writeJSON(w, http.StatusAccepted, body)
	return true
}

// --- shared helpers ---------------------------------------------------------

// scopedActor returns the verified actor and the organization the middleware
// already proved matches the signed active organization claim.
func scopedActor(w http.ResponseWriter, r *http.Request) (authmw.AuthContext, string, bool) {
	auth, ok := authmw.Auth(r)
	if !ok {
		writeError(w, r, http.StatusUnauthorized, "unauthorized", "Authentication is required.")
		return authmw.AuthContext{}, "", false
	}
	return auth, auth.ActiveOrganizationID, true
}

func decodeOrganizationRequest(w http.ResponseWriter, r *http.Request, destination any) bool {
	if r.Body == nil {
		writeError(w, r, http.StatusBadRequest, "invalid_request", "That request could not be read.")
		return false
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxOrganizationRequestBytes))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(destination); err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_request", "That request could not be read.")
		return false
	}
	if err := decoder.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		writeError(w, r, http.StatusBadRequest, "invalid_request", "That request could not be read.")
		return false
	}
	return true
}

func pageParameters(w http.ResponseWriter, r *http.Request) (*organizations.Cursor, int, bool) {
	cursor, err := organizations.DecodeCursor(r.URL.Query().Get("cursor"))
	if err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_request", "That page could not be loaded.")
		return nil, 0, false
	}
	limit := organizations.DefaultPageSize
	if raw := strings.TrimSpace(r.URL.Query().Get("limit")); raw != "" {
		parsed, parseErr := strconv.Atoi(raw)
		if parseErr != nil {
			writeError(w, r, http.StatusBadRequest, "invalid_request", "That page could not be loaded.")
			return nil, 0, false
		}
		limit = parsed
	}
	return cursor, organizations.ClampPageSize(limit), true
}

// organizationErrorResponses maps every reviewed domain error to its HTTP
// status and user-safe copy. An unmapped error becomes a generic internal
// failure so no provider or database detail can escape.
var organizationErrorResponses = map[string]struct {
	status  int
	message string
}{
	"organization_name_invalid":       {http.StatusBadRequest, "Enter a workspace name between 1 and 100 characters."},
	"organization_limit_reached":      {http.StatusConflict, "You have reached the workspace limit."},
	"organization_not_found":          {http.StatusNotFound, "That workspace is unavailable."},
	"organization_forbidden":          {http.StatusForbidden, "You do not have access to that workspace action."},
	"organization_archived":           {http.StatusConflict, "That workspace is archived."},
	"last_admin_required":             {http.StatusConflict, "A workspace needs at least one admin."},
	"member_not_found":                {http.StatusNotFound, "That person is not in this workspace."},
	"invitation_invalid":              {http.StatusBadRequest, "Check the email addresses and try again."},
	"invitation_already_pending":      {http.StatusConflict, "That person already has a pending invitation."},
	"domain_invalid":                  {http.StatusBadRequest, "Enter a valid company domain."},
	"domain_already_claimed":          {http.StatusConflict, "That domain is already verified by another workspace."},
	"domain_limit_reached":            {http.StatusConflict, "You have reached the domain limit."},
	"organization_mutation_conflict":  {http.StatusConflict, "That request was already submitted with different details."},
	"organization_mutation_in_flight": {http.StatusConflict, "That request was already submitted."},
	// 202: the provider outcome is unknown. The client polls the operation and
	// must never resubmit, which is what prevents a duplicate workspace.
	"organization_mutation_pending": {http.StatusAccepted, "Finishing workspace setup..."},
	"idempotency_key_invalid":       {http.StatusBadRequest, "That request could not be read."},
	"cloud_unavailable":             {http.StatusServiceUnavailable, "Couldn't load your workspace. Try again."},
	"cursor_invalid":                {http.StatusBadRequest, "That page could not be loaded."},
}

func writeOrganizationError(w http.ResponseWriter, r *http.Request, err error) {
	code := organizations.SafeCode(err)
	if code == "" && errors.Is(err, organizations.ErrCursorInvalid) {
		code = "cursor_invalid"
	}
	if response, known := organizationErrorResponses[code]; known {
		writeFault(w, r, response.status, code, response.message, err)
		return
	}
	writeFault(w, r, http.StatusInternalServerError, "internal", "The request could not be completed.", err)
}
