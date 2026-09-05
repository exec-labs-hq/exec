package handlers

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"

	authmw "github.com/exec/api/internal/http/middleware"
	"github.com/exec/api/internal/plans"
	"github.com/go-chi/chi/v5"
)

// maxPlanRequestBytes bounds a plan request body. A confirm carries the whole
// aggregate (plan.md + optional PRDs + task definitions), each document capped at
// 64 KB by the domain, so a generous but finite ceiling keeps memory bounded.
//
// It is also the only limit on a comment. The domain deliberately imposes none,
// because a review comment is worth as many words as the reviewer needs, but a
// request still has to fit in memory. Anything refused here is refused with a
// specific message, never as a generic malformed request: someone who wrote
// several hundred pages is owed an explanation they can act on.
const maxPlanRequestBytes = 2 << 20

// errRequestTooLarge distinguishes "more than this endpoint can carry" from
// "not valid JSON", which are the same error to a decoder and completely
// different problems to a person.
var errRequestTooLarge = errors.New("request too large")

// Plans adapts HTTP to the plans service. It holds no policy and no SQL: it
// validates shapes, resolves the verified actor and organization, and renders
// the JSON contract. React never calls this directly; the desktop's Rust cloud
// client does.
type Plans struct{ Service *plans.Service }

// --- request bodies ---------------------------------------------------------

type createPlanRequest struct {
	ID               string `json:"id"`
	CanonicalRemote  string `json:"canonicalRemote"`
	RepositoryOrigin string `json:"repositoryOrigin"`
	RepositoryName   string `json:"repositoryName"`
	Title            string `json:"title"`
	Slug             string `json:"slug"`
	Branch           string `json:"branch"`
	BaseCommit       string `json:"baseCommit"`
}

type confirmMemberRequest struct {
	LogicalPath string `json:"logicalPath"`
	Kind        string `json:"kind"`
	ExecTaskID  string `json:"execTaskId"`
	Body        string `json:"body"`
	Digest      string `json:"digest"`
}

type confirmSubPlanRequest struct {
	ExecTaskID string `json:"execTaskId"`
	Title      string `json:"title"`
	Position   int    `json:"position"`
	Kind       string `json:"kind"`
}

type confirmRequest struct {
	PlanRevisionID       string                  `json:"planRevisionId"`
	AggregateDigest      string                  `json:"aggregateDigest"`
	TreeHash             string                  `json:"treeHash"`
	BaseBranch           string                  `json:"baseBranch"`
	BaseCommit           string                  `json:"baseCommit"`
	PlannedAgainstCommit string                  `json:"plannedAgainstCommit"`
	WorkingTreeDirty     bool                    `json:"workingTreeDirty"`
	Members              []confirmMemberRequest  `json:"members"`
	SubPlans             []confirmSubPlanRequest `json:"subPlans"`
}

type observeRequest struct {
	ExecTaskID string `json:"execTaskId"`
	Checked    bool   `json:"checked"`
	Evidence   string `json:"evidence"`
	Digest     string `json:"digest"`
	Source     string `json:"source"`
}

type planCommentRequest struct {
	ID              string `json:"id"`
	PlanRevisionID  string `json:"planRevisionId"`
	ParentCommentID string `json:"parentCommentId"`
	AnchorSection   string `json:"anchorSection"`
	AnchorSelection string `json:"anchorSelection"`
	Body            string `json:"body"`
}

type planCommentStateRequest struct {
	State string `json:"state"`
}

type planPriorityRequest struct {
	Priority string `json:"priority"`
}

type aiReviewCommentRequest struct {
	ID              string `json:"id"`
	AnchorSection   string `json:"section"`
	AnchorSelection string `json:"selection"`
	Severity        string `json:"severity"`
	Body            string `json:"body"`
	SuggestedFix    string `json:"suggestedFix"`
}

type aiReviewBatchReviewerRequest struct {
	RunID     string `json:"runId"`
	HarnessID string `json:"harnessId"`
	ModelID   string `json:"modelId"`
}

// The batch id is the idempotency key. It is client-reserved so a retry after a
// lost response returns the same batch instead of charging the providers twice.
type aiReviewBatchRequest struct {
	BatchID        string                         `json:"batchId"`
	PlanRevisionID string                         `json:"planRevisionId"`
	Reviewers      []aiReviewBatchReviewerRequest `json:"reviewers"`
}

type aiReviewIngestRequest struct {
	RunID          string                   `json:"runId"`
	PlanRevisionID string                   `json:"planRevisionId"`
	HarnessID      string                   `json:"harnessId"`
	ModelID        string                   `json:"modelId"`
	State          string                   `json:"state"`
	ReasonCode     string                   `json:"reasonCode"`
	Verdict        string                   `json:"verdict"`
	Comments       []aiReviewCommentRequest `json:"comments"`
}

// --- handlers ---------------------------------------------------------------

// Create creates a plan (or returns the existing one for a re-sent client id).
func (h *Plans) Create(w http.ResponseWriter, r *http.Request) {
	auth, ok := authmw.Auth(r)
	if !ok {
		writeError(w, r, http.StatusUnauthorized, "unauthorized", "Authentication is required.")
		return
	}
	var body createPlanRequest
	if err := decodePlanJSON(w, r, &body); err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_request", "That request could not be read.")
		return
	}
	plan, err := h.Service.CreatePlan(r.Context(), auth.ActiveOrganizationID, auth.UserID, plans.CreatePlanInput{
		ID:               body.ID,
		CanonicalRemote:  body.CanonicalRemote,
		RepositoryOrigin: body.RepositoryOrigin,
		RepositoryName:   body.RepositoryName,
		Title:            body.Title,
		Slug:             body.Slug,
		Branch:           body.Branch,
		BaseCommit:       body.BaseCommit,
	})
	if err != nil {
		writePlanError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"plan": plan})
}

// List returns the org Artifacts index, cursor-paginated.
func (h *Plans) List(w http.ResponseWriter, r *http.Request) {
	auth, ok := authmw.Auth(r)
	if !ok {
		writeError(w, r, http.StatusUnauthorized, "unauthorized", "Authentication is required.")
		return
	}
	limit := 0
	if raw := r.URL.Query().Get("limit"); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil {
			limit = n
		}
	}
	items, next, err := h.Service.ListPlans(r.Context(), auth.ActiveOrganizationID, plans.ListFilter{
		CloudRepositoryID: r.URL.Query().Get("repo"),
		Status:            r.URL.Query().Get("status"),
		Cursor:            r.URL.Query().Get("cursor"),
		Limit:             limit,
	})
	if err != nil {
		writePlanError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"plans": items, "nextCursor": next})
}

// Get returns a plan with its checklist.
func (h *Plans) Get(w http.ResponseWriter, r *http.Request) {
	auth, ok := authmw.Auth(r)
	if !ok {
		writeError(w, r, http.StatusUnauthorized, "unauthorized", "Authentication is required.")
		return
	}
	detail, err := h.Service.GetPlan(r.Context(), auth.ActiveOrganizationID, chi.URLParam(r, "plan_id"))
	if err != nil {
		writePlanError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, detail)
}

// Confirm indexes a disk-published snapshot. Owner only.
func (h *Plans) Confirm(w http.ResponseWriter, r *http.Request) {
	auth, ok := authmw.Auth(r)
	if !ok {
		writeError(w, r, http.StatusUnauthorized, "unauthorized", "Authentication is required.")
		return
	}
	var body confirmRequest
	if err := decodePlanJSON(w, r, &body); err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_request", "That request could not be read.")
		return
	}
	in := plans.ConfirmInput{
		PlanRevisionID:       body.PlanRevisionID,
		AggregateDigest:      body.AggregateDigest,
		TreeHash:             body.TreeHash,
		BaseBranch:           body.BaseBranch,
		BaseCommit:           body.BaseCommit,
		PlannedAgainstCommit: body.PlannedAgainstCommit,
		WorkingTreeDirty:     body.WorkingTreeDirty,
	}
	for _, m := range body.Members {
		in.Members = append(in.Members, plans.ConfirmMember{
			LogicalPath: m.LogicalPath, Kind: m.Kind, ExecTaskID: m.ExecTaskID,
			Body: m.Body, Digest: m.Digest,
		})
	}
	for _, s := range body.SubPlans {
		in.SubPlans = append(in.SubPlans, plans.ConfirmSubPlan{
			ExecTaskID: s.ExecTaskID, Title: s.Title, Position: s.Position,
			Kind: plans.SubPlanKind(s.Kind),
		})
	}
	if err := h.Service.Confirm(r.Context(), auth.ActiveOrganizationID, auth.UserID, chi.URLParam(r, "plan_id"), in); err != nil {
		writePlanError(w, r, err)
		return
	}
	detail, err := h.Service.GetPlan(r.Context(), auth.ActiveOrganizationID, chi.URLParam(r, "plan_id"))
	if err != nil {
		writePlanError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, detail)
}

// Observe ingests one id-keyed task transition. Owner only.
func (h *Plans) Observe(w http.ResponseWriter, r *http.Request) {
	auth, ok := authmw.Auth(r)
	if !ok {
		writeError(w, r, http.StatusUnauthorized, "unauthorized", "Authentication is required.")
		return
	}
	var body observeRequest
	if err := decodePlanJSON(w, r, &body); err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_request", "That request could not be read.")
		return
	}
	transitioned, err := h.Service.Observe(r.Context(), auth.ActiveOrganizationID, auth.UserID, chi.URLParam(r, "plan_id"), plans.ObserveInput{
		ExecTaskID: body.ExecTaskID, Checked: body.Checked, Evidence: body.Evidence,
		Digest: body.Digest, Source: body.Source,
	})
	if err != nil {
		writePlanError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"transitioned": transitioned})
}

func expectedPlanVersion(w http.ResponseWriter, r *http.Request) (int64, bool) {
	version, err := strconv.ParseInt(strings.TrimSpace(r.Header.Get("If-Match")), 10, 64)
	if err != nil || version <= 0 {
		writeError(w, r, http.StatusBadRequest, "precondition_required", "A current plan version is required.")
		return 0, false
	}
	return version, true
}

func planIdempotencyKey(w http.ResponseWriter, r *http.Request) (string, bool) {
	key := strings.TrimSpace(r.Header.Get("Idempotency-Key"))
	if key == "" || len(key) > 128 {
		writeError(w, r, http.StatusBadRequest, "idempotency_key_required", "A valid idempotency key is required.")
		return "", false
	}
	return key, true
}

func (h *Plans) AddComment(w http.ResponseWriter, r *http.Request) {
	auth, ok := authmw.Auth(r)
	if !ok {
		writeError(w, r, http.StatusUnauthorized, "unauthorized", "Authentication is required.")
		return
	}
	var body planCommentRequest
	operationKey, ok := planIdempotencyKey(w, r)
	if !ok {
		return
	}
	if err := decodePlanJSON(w, r, &body); err != nil {
		if errors.Is(err, errRequestTooLarge) {
			writeError(w, r, http.StatusRequestEntityTooLarge, "comment_too_large",
				"That comment is too long to send. Shorten it, or split it into two comments.")
			return
		}
		writeError(w, r, http.StatusBadRequest, "invalid_request", "That request could not be read.")
		return
	}
	comment := plans.PlanComment{
		ID: body.ID, PlanRevisionID: body.PlanRevisionID, AnchorSection: body.AnchorSection,
		AnchorSelection: body.AnchorSelection, Body: body.Body,
	}
	// An absent parent and an empty parent are the same thing over the wire, and
	// only one of them may reach the domain as a value.
	if body.ParentCommentID != "" {
		comment.ParentCommentID = &body.ParentCommentID
	}
	if err := h.Service.AddHumanComment(r.Context(), auth.ActiveOrganizationID, auth.UserID, chi.URLParam(r, "plan_id"), comment, operationKey); err != nil {
		writePlanError(w, r, err)
		return
	}
	h.writeDetail(w, r, auth.ActiveOrganizationID)
}

// UpdateCommentState resolves or reopens one thread. It carries no If-Match:
// resolving a thread is not a plan edit and must not race the plan's version,
// which a teammate's unrelated confirm would otherwise invalidate.
func (h *Plans) UpdateCommentState(w http.ResponseWriter, r *http.Request) {
	auth, ok := authmw.Auth(r)
	if !ok {
		writeError(w, r, http.StatusUnauthorized, "unauthorized", "Authentication is required.")
		return
	}
	operationKey, ok := planIdempotencyKey(w, r)
	if !ok {
		return
	}
	var body planCommentStateRequest
	if decodePlanJSON(w, r, &body) != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_request", "That request could not be read.")
		return
	}
	if err := h.Service.SetCommentState(r.Context(), auth.ActiveOrganizationID, auth.UserID,
		chi.URLParam(r, "plan_id"), chi.URLParam(r, "comment_id"), body.State, operationKey); err != nil {
		writePlanError(w, r, err)
		return
	}
	h.writeDetail(w, r, auth.ActiveOrganizationID)
}

func (h *Plans) UpdatePriority(w http.ResponseWriter, r *http.Request) {
	auth, ok := authmw.Auth(r)
	if !ok {
		writeError(w, r, http.StatusUnauthorized, "unauthorized", "Authentication is required.")
		return
	}
	version, ok := expectedPlanVersion(w, r)
	if !ok {
		return
	}
	operationKey, ok := planIdempotencyKey(w, r)
	if !ok {
		return
	}
	var body planPriorityRequest
	if decodePlanJSON(w, r, &body) != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_request", "That request could not be read.")
		return
	}
	if err := h.Service.SetPriority(r.Context(), auth.ActiveOrganizationID, auth.UserID, chi.URLParam(r, "plan_id"), plans.Priority(body.Priority), version, operationKey); err != nil {
		writePlanError(w, r, err)
		return
	}
	h.writeDetail(w, r, auth.ActiveOrganizationID)
}

// StartAIReviewBatch admits one to three reviewers against one confirmed
// revision. It returns the whole plan detail, so the caller reads the durable
// batch and its queued runs from the same response that admitted them.
func (h *Plans) StartAIReviewBatch(w http.ResponseWriter, r *http.Request) {
	auth, ok := authmw.Auth(r)
	if !ok {
		writeError(w, r, http.StatusUnauthorized, "unauthorized", "Authentication is required.")
		return
	}
	operationKey, ok := planIdempotencyKey(w, r)
	if !ok {
		return
	}
	var body aiReviewBatchRequest
	if decodePlanJSON(w, r, &body) != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_request", "That request could not be read.")
		return
	}
	in := plans.AIReviewBatchInput{BatchID: body.BatchID, PlanRevisionID: body.PlanRevisionID}
	for _, reviewer := range body.Reviewers {
		in.Reviewers = append(in.Reviewers, plans.AIReviewBatchReviewer{
			RunID: reviewer.RunID, HarnessID: reviewer.HarnessID, ModelID: reviewer.ModelID,
		})
	}
	if err := h.Service.StartAIReviewBatch(r.Context(), auth.ActiveOrganizationID, auth.UserID,
		chi.URLParam(r, "plan_id"), in, operationKey); err != nil {
		writePlanError(w, r, err)
		return
	}
	h.writeDetail(w, r, auth.ActiveOrganizationID)
}

// MarkAIReviewRunRunning records that a harness session was admitted for one
// queued run. It carries no body: the run id is the whole request, and the
// transition it performs is a compare-and-set with no other input.
func (h *Plans) MarkAIReviewRunRunning(w http.ResponseWriter, r *http.Request) {
	auth, ok := authmw.Auth(r)
	if !ok {
		writeError(w, r, http.StatusUnauthorized, "unauthorized", "Authentication is required.")
		return
	}
	if err := h.Service.MarkAIReviewRunRunning(r.Context(), auth.ActiveOrganizationID, auth.UserID,
		chi.URLParam(r, "plan_id"), chi.URLParam(r, "run_id")); err != nil {
		writePlanError(w, r, err)
		return
	}
	h.writeDetail(w, r, auth.ActiveOrganizationID)
}

func (h *Plans) IngestAIReview(w http.ResponseWriter, r *http.Request) {
	auth, ok := authmw.Auth(r)
	if !ok {
		writeError(w, r, http.StatusUnauthorized, "unauthorized", "Authentication is required.")
		return
	}
	operationKey, ok := planIdempotencyKey(w, r)
	if !ok {
		return
	}
	var body aiReviewIngestRequest
	if decodePlanJSON(w, r, &body) != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_request", "That request could not be read.")
		return
	}
	in := plans.AIReviewIngestInput{
		RunID: body.RunID, PlanRevisionID: body.PlanRevisionID, HarnessID: body.HarnessID,
		ModelID: body.ModelID, State: body.State, ReasonCode: body.ReasonCode, Verdict: body.Verdict,
	}
	for _, comment := range body.Comments {
		in.Comments = append(in.Comments, plans.AIReviewCommentInput{
			ID: comment.ID, AnchorSection: comment.AnchorSection, AnchorSelection: comment.AnchorSelection,
			Severity: comment.Severity, Body: comment.Body, SuggestedFix: comment.SuggestedFix,
		})
	}
	if err := h.Service.IngestAIReview(r.Context(), auth.ActiveOrganizationID, auth.UserID, chi.URLParam(r, "plan_id"), in, operationKey); err != nil {
		writePlanError(w, r, err)
		return
	}
	h.writeDetail(w, r, auth.ActiveOrganizationID)
}

func (h *Plans) writeDetail(w http.ResponseWriter, r *http.Request, orgID string) {
	detail, err := h.Service.GetPlan(r.Context(), orgID, chi.URLParam(r, "plan_id"))
	if err != nil {
		writePlanError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, detail)
}

// --- helpers ----------------------------------------------------------------

func decodePlanJSON(w http.ResponseWriter, r *http.Request, dst any) error {
	if !strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") {
		return errors.New("content type")
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxPlanRequestBytes)
	d := json.NewDecoder(r.Body)
	d.DisallowUnknownFields()
	if err := d.Decode(dst); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			return errRequestTooLarge
		}
		return err
	}
	var trailing any
	if err := d.Decode(&trailing); !errors.Is(err, io.EOF) {
		return errors.New("trailing json")
	}
	return nil
}

func writePlanError(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, plans.ErrCommentNotFound):
		writeError(w, r, http.StatusNotFound, "comment_not_found", "That comment is no longer available.")
	case errors.Is(err, plans.ErrNotFound):
		writeError(w, r, http.StatusNotFound, "plan_not_found", "That plan is unavailable.")
	case errors.Is(err, plans.ErrForbidden):
		writeError(w, r, http.StatusForbidden, "plan_forbidden", "You do not have access to that plan action.")
	case errors.Is(err, plans.ErrVersionConflict):
		writeError(w, r, http.StatusConflict, "version_conflict", "This plan changed since you loaded it. Reload and try again.")
	case errors.Is(err, plans.ErrLocalShareBlocked):
		writeError(w, r, http.StatusConflict, "local_repository", "Add a remote to share this plan with your team.")
	case errors.Is(err, plans.ErrValidation):
		writeError(w, r, http.StatusBadRequest, "invalid_request", "That request could not be completed.")
	default:
		writeError(w, r, http.StatusInternalServerError, "internal", "The request could not be completed.")
	}
}
