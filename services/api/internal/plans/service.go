package plans

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"regexp"
	"strings"
)

// MembershipChecker verifies a user is an active member of an organization. It
// is satisfied by the shared organization membership adapter, so every place
// that needs "is this person on the team" reuses one source of truth.
type MembershipChecker interface {
	IsMember(ctx context.Context, organizationID, userID string) (bool, error)
}

// Service is the orchestration layer: it enforces per-plan authorization,
// validates portable input, and coordinates the repository. It never trusts a
// client-supplied actor; the caller passes the verified user and organization.
type Service struct {
	repo        *Repository
	memberships MembershipChecker
}

// NewService builds the plans service.
func NewService(repo *Repository, memberships MembershipChecker) *Service {
	return &Service{repo: repo, memberships: memberships}
}

var slugPattern = regexp.MustCompile(`^[a-z0-9]+(?:-[a-z0-9]+)*$`)
var identifierPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)

// CreatePlan creates a plan owned by the actor, or returns the existing plan if
// the client-reserved id was already created (idempotent create). Any active org
// member may create; the creator becomes the owner.
func (s *Service) CreatePlan(ctx context.Context, orgID, actorUserID string, in CreatePlanInput) (Plan, error) {
	if existing, err := s.repo.GetPlan(ctx, orgID, in.ID); err == nil {
		return existing, nil
	} else if !errors.Is(err, ErrNotFound) {
		return Plan{}, err
	}
	title := strings.TrimSpace(in.Title)
	if in.ID == "" || len(title) == 0 || len(title) > 200 || !slugPattern.MatchString(in.Slug) {
		return Plan{}, ErrValidation
	}
	plan := Plan{
		ID:             in.ID,
		OrganizationID: orgID,
		OwnerUserID:    actorUserID,
		Title:          title,
		Slug:           in.Slug,
		Status:         StatusPlanning,
		Branch:         in.Branch,
	}
	if in.BaseCommit != "" {
		plan.BaseCommit = &in.BaseCommit
	}
	err := s.repo.InTx(ctx, func(q Querier) error {
		repoID, err := s.repo.UpsertRepository(ctx, q, orgID, in)
		if err != nil {
			return err
		}
		plan.CloudRepositoryID = repoID
		return s.repo.CreatePlan(ctx, q, plan)
	})
	if err != nil {
		return Plan{}, err
	}
	return s.repo.GetPlan(ctx, orgID, in.ID)
}

// PlanDetail bundles a plan with its checklist for the get/read path. The
// reviewer and review collections are AI-only: human review is comment threads,
// which arrive in Comments.
type PlanDetail struct {
	Plan              Plan              `json:"plan"`
	SubPlans          []SubPlan         `json:"subPlans"`
	ConfirmedPlanBody *string           `json:"confirmedPlanBody,omitempty"`
	Reviewers         []PlanReviewer    `json:"reviewers"`
	Comments          []PlanComment     `json:"comments"`
	Reviews           []PlanReview      `json:"reviews"`
	ReviewRuns        []PlanReviewRun   `json:"reviewRuns"`
	ReviewBatches     []PlanReviewBatch `json:"reviewBatches"`
}

// projectBatches fills each batch's derived state from the runs that belong to
// it. This is the only place the projection is computed, so a batch summary and
// its reviewer rows can never tell the reader two different stories.
func projectBatches(batches []PlanReviewBatch, runs []PlanReviewRun) []PlanReviewBatch {
	byBatch := make(map[string][]PlanReviewRun, len(batches))
	for _, run := range runs {
		byBatch[run.BatchID] = append(byBatch[run.BatchID], run)
	}
	for i := range batches {
		batches[i].State, batches[i].CompletedAt = DeriveBatchState(byBatch[batches[i].ID])
	}
	return batches
}

// GetPlan returns a plan and its sub-plans. Any active org member may read.
func (s *Service) GetPlan(ctx context.Context, orgID, planID string) (PlanDetail, error) {
	plan, err := s.repo.GetPlan(ctx, orgID, planID)
	if err != nil {
		return PlanDetail{}, err
	}
	subs, err := s.repo.ListSubPlans(ctx, planID)
	if err != nil {
		return PlanDetail{}, err
	}
	body, err := s.repo.ConfirmedPlanBody(ctx, plan.ID)
	if err != nil {
		return PlanDetail{}, err
	}
	reviewers, err := s.repo.ListReviewers(ctx, plan.ID)
	if err != nil {
		return PlanDetail{}, err
	}
	comments, err := s.repo.ListComments(ctx, plan.ID)
	if err != nil {
		return PlanDetail{}, err
	}
	reviews, err := s.repo.ListReviews(ctx, plan.ID)
	if err != nil {
		return PlanDetail{}, err
	}
	runs, err := s.repo.ListReviewRuns(ctx, plan.ID)
	if err != nil {
		return PlanDetail{}, err
	}
	batches, err := s.repo.ListReviewBatches(ctx, plan.ID)
	if err != nil {
		return PlanDetail{}, err
	}
	return PlanDetail{
		Plan: plan, SubPlans: subs, ConfirmedPlanBody: body, Reviewers: reviewers,
		Comments: comments, Reviews: reviews, ReviewRuns: runs,
		ReviewBatches: projectBatches(batches, runs),
	}, nil
}

// ListPlans returns the org's Artifacts index.
func (s *Service) ListPlans(ctx context.Context, orgID string, f ListFilter) ([]Plan, string, error) {
	return s.repo.ListPlans(ctx, orgID, f)
}

// Confirm records an immutable snapshot. Owner only.
func (s *Service) Confirm(ctx context.Context, orgID, actorUserID, planID string, in ConfirmInput) error {
	plan, err := s.repo.GetPlan(ctx, orgID, planID)
	if err != nil {
		return err
	}
	if !CanEdit(plan, actorUserID) {
		return ErrForbidden
	}
	if in.PlanRevisionID == "" || in.AggregateDigest == "" || in.BaseBranch == "" ||
		in.BaseCommit == "" || in.PlannedAgainstCommit == "" {
		return ErrValidation
	}
	for _, m := range in.Members {
		if m.LogicalPath == "" || m.Digest == "" {
			return ErrValidation
		}
		if (m.Kind == "task") != (m.ExecTaskID != "") {
			return ErrValidation
		}
	}
	return s.repo.Confirm(ctx, planID, in, actorUserID)
}

// Observe ingests one id-keyed task transition. Owner only in v1. Reports
// whether a state transition actually occurred.
func (s *Service) Observe(ctx context.Context, orgID, actorUserID, planID string, in ObserveInput) (bool, error) {
	plan, err := s.repo.GetPlan(ctx, orgID, planID)
	if err != nil {
		return false, err
	}
	if !CanObserve(plan, actorUserID) {
		return false, ErrForbidden
	}
	if in.ExecTaskID == "" {
		return false, ErrValidation
	}
	return s.repo.Observe(ctx, planID, in, actorUserID)
}

// SetPriority lets only the plan owner set the portable triage fact. This is a
// normal versioned plan mutation, not a renderer convention.
func (s *Service) SetPriority(ctx context.Context, orgID, actorUserID, planID string, priority Priority, expectedVersion int64, operationKey string) error {
	plan, err := s.repo.GetPlan(ctx, orgID, planID)
	if err != nil {
		return err
	}
	if !CanEdit(plan, actorUserID) {
		return ErrForbidden
	}
	if !ValidPriority(priority) {
		return ErrValidation
	}
	return s.repo.SetPriority(ctx, planID, priority, expectedVersion, operationKey, requestHash(string(priority), fmt.Sprint(expectedVersion)))
}

// AddHumanComment records a comment or a reply on the confirmed revision.
//
// Any active member of the organization may comment: a plan is reviewed by the
// team that owns it, and administering a reviewer list was ceremony that bought
// nothing. Comment bodies and quoted selections are deliberately uncapped; the
// HTTP request ceiling is the only bound, so nobody has to edit a review note
// down to fit a number the domain invented.
func (s *Service) AddHumanComment(ctx context.Context, orgID, actorUserID, planID string, comment PlanComment, operationKey string) error {
	plan, err := s.repo.GetPlan(ctx, orgID, planID)
	if err != nil {
		return err
	}
	if plan.ConfirmedPlanRevisionID == nil || comment.PlanRevisionID != *plan.ConfirmedPlanRevisionID ||
		!identifierPattern.MatchString(comment.ID) || strings.TrimSpace(comment.Body) == "" {
		return ErrValidation
	}
	if len(comment.AnchorSection) > 512 {
		return ErrValidation
	}
	if comment.ParentCommentID != nil {
		// A reply belongs to its parent's thread and nothing else: the anchor and
		// the state live on the root, so a reply that carried its own would give
		// the thread two answers to where it points.
		if !identifierPattern.MatchString(*comment.ParentCommentID) ||
			comment.AnchorSection != "" || comment.AnchorSelection != "" {
			return ErrValidation
		}
	}
	comment.PlanID = planID
	comment.AuthorUserID = &actorUserID
	return s.repo.AddHumanComment(ctx, comment, operationKey, requestHash(
		comment.ID, comment.PlanRevisionID, derefOr(comment.ParentCommentID, ""),
		comment.AnchorSection, comment.AnchorSelection, comment.Body))
}

// SetCommentState resolves or reopens a thread. Any active organization member
// may do either: the person who can answer a question is not always the person
// who asked it, and a thread nobody can close is a thread everyone ignores.
func (s *Service) SetCommentState(ctx context.Context, orgID, actorUserID, planID, commentID, state, operationKey string) error {
	if _, err := s.repo.GetPlan(ctx, orgID, planID); err != nil {
		return err
	}
	if !identifierPattern.MatchString(commentID) || !ValidCommentState(state) {
		return ErrValidation
	}
	return s.repo.SetCommentState(ctx, planID, commentID, state, actorUserID, operationKey,
		requestHash(commentID, state))
}

func derefOr(value *string, fallback string) string {
	if value == nil {
		return fallback
	}
	return *value
}

// StartAIReviewBatch admits one submission of one to three reviewers.
//
// Everything durable happens in one transaction inside the repository: the
// batch, every queued run, and the idempotency claim. Nothing here starts a
// harness session, so a caller that crashes immediately afterwards leaves
// queued rows the coordinator can reconcile rather than orphaned processes.
func (s *Service) StartAIReviewBatch(
	ctx context.Context, orgID, actorUserID, planID string, in AIReviewBatchInput, operationKey string,
) error {
	plan, err := s.repo.GetPlan(ctx, orgID, planID)
	if err != nil {
		return err
	}
	if !CanManageReview(plan, actorUserID) {
		return ErrForbidden
	}
	// A review describes an immutable confirmed revision. Refusing here rather
	// than in the repository keeps the "not your plan" and "not confirmed"
	// answers distinct for the caller.
	if plan.ConfirmedPlanRevisionID == nil || *plan.ConfirmedPlanRevisionID != in.PlanRevisionID {
		return ErrValidation
	}
	if !identifierPattern.MatchString(in.BatchID) || !identifierPattern.MatchString(in.PlanRevisionID) {
		return ErrValidation
	}
	if len(in.Reviewers) < 1 || len(in.Reviewers) > MaxBatchReviewers {
		return ErrValidation
	}
	// Two identical reviewers are two provider charges for one opinion, and a
	// reused run id would let one reviewer settle another's result.
	seenPairs := make(map[string]bool, len(in.Reviewers))
	seenRuns := make(map[string]bool, len(in.Reviewers))
	for _, reviewer := range in.Reviewers {
		if !identifierPattern.MatchString(reviewer.RunID) ||
			!validHarnessPair(reviewer.HarnessID, reviewer.ModelID) {
			return ErrValidation
		}
		pair := reviewer.HarnessID + "\x00" + reviewer.ModelID
		if seenPairs[pair] || seenRuns[reviewer.RunID] || reviewer.RunID == in.BatchID {
			return ErrValidation
		}
		seenPairs[pair], seenRuns[reviewer.RunID] = true, true
	}
	limits := AllocateCommentLimits(len(in.Reviewers))
	if limits == nil {
		return ErrValidation
	}
	return s.repo.AdmitAIReviewBatch(ctx, orgID, actorUserID, planID, in, limits, operationKey,
		requestHash(append([]string{in.BatchID, in.PlanRevisionID}, reviewerHashParts(in.Reviewers)...)...))
}

// reviewerHashParts flattens the ordered reviewer set for the idempotency
// request hash. Order is included, so the same reviewers submitted in a
// different order are a different request rather than a silent replay.
func reviewerHashParts(reviewers []AIReviewBatchReviewer) []string {
	parts := make([]string, 0, len(reviewers)*3)
	for _, reviewer := range reviewers {
		parts = append(parts, reviewer.RunID, reviewer.HarnessID, reviewer.ModelID)
	}
	return parts
}

func validHarnessPair(harnessID, modelID string) bool {
	return strings.TrimSpace(harnessID) != "" && len(harnessID) <= 128 &&
		strings.TrimSpace(modelID) != "" && len(modelID) <= 256
}

// MarkAIReviewRunRunning records that Harness Host admitted a session for one
// already-admitted run. It is a compare-and-set, not an assignment, so a run
// that Stop or a timeout settled first stays settled.
func (s *Service) MarkAIReviewRunRunning(ctx context.Context, orgID, actorUserID, planID, runID string) error {
	plan, err := s.repo.GetPlan(ctx, orgID, planID)
	if err != nil {
		return err
	}
	if !CanManageReview(plan, actorUserID) {
		return ErrForbidden
	}
	if !identifierPattern.MatchString(runID) {
		return ErrValidation
	}
	return s.repo.StartAIReviewRun(ctx, planID, runID)
}

func (s *Service) IngestAIReview(ctx context.Context, orgID, actorUserID, planID string, in AIReviewIngestInput, operationKey string) error {
	plan, err := s.repo.GetPlan(ctx, orgID, planID)
	if err != nil {
		return err
	}
	if !CanManageReview(plan, actorUserID) || plan.ConfirmedPlanRevisionID == nil {
		return ErrForbidden
	}
	if !identifierPattern.MatchString(in.RunID) || !identifierPattern.MatchString(in.PlanRevisionID) ||
		!validHarnessPair(in.HarnessID, in.ModelID) || len(in.Comments) > MaxBatchComments {
		return ErrValidation
	}
	switch in.State {
	case RunQueued, RunRunning:
		if in.ReasonCode != "" || in.Verdict != "" || len(in.Comments) != 0 {
			return ErrValidation
		}
	// Stop is the person's decision and a failure is the system's. Both are
	// terminal without output, so they validate identically and stay distinct
	// only in the state the reader sees.
	case RunFailed, RunStopped:
		if !identifierPattern.MatchString(in.ReasonCode) || in.Verdict != "" || len(in.Comments) != 0 {
			return ErrValidation
		}
	case RunSucceeded:
		if in.ReasonCode != "" || (in.Verdict != "approved" && in.Verdict != "changes_requested") {
			return ErrValidation
		}
		for _, comment := range in.Comments {
			if !identifierPattern.MatchString(comment.ID) || len(comment.AnchorSection) > 512 ||
				len(comment.AnchorSelection) > 2048 || strings.TrimSpace(comment.Body) == "" ||
				len(comment.Body) > 4096 || len(comment.SuggestedFix) > 4096 ||
				(comment.Severity != "low" && comment.Severity != "med" && comment.Severity != "high") {
				return ErrValidation
			}
		}
	default:
		return ErrValidation
	}
	return s.repo.IngestAIReview(ctx, orgID, planID, in, operationKey, requestHash(
		in.RunID, in.PlanRevisionID, in.HarnessID, in.ModelID, in.State, in.ReasonCode, in.Verdict, fmt.Sprint(in.Comments),
	))
}

func requestHash(parts ...string) string {
	digest := sha256.Sum256([]byte(strings.Join(parts, "\x00")))
	return fmt.Sprintf("%x", digest)
}
