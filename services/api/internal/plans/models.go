// Package plans owns Exec's cadence plan domain: the org-scoped index and
// collaboration store that lags authoritative on-disk .exec content.
//
// Content truth lives on disk in git; these types back the global Artifacts
// library, optional review, task progress, and drift. Nothing here trusts a
// client-supplied actor identity: the authenticated user and their active
// organization arrive from verified middleware, and per-plan authorization is
// resolved in authz.go against that identity.
package plans

import "time"

// Status is a plan's lifecycle state, mirrored from disk activity.
type Status string

const (
	StatusBacklog    Status = "backlog"
	StatusPlanning   Status = "planning"
	StatusInProgress Status = "in_progress"
	StatusReview     Status = "review"
	StatusDone       Status = "done"
	StatusBlocked    Status = "blocked"
)

// ValidStatus reports whether a value is a known plan status.
func ValidStatus(v string) bool {
	switch Status(v) {
	case StatusBacklog, StatusPlanning, StatusInProgress, StatusReview, StatusDone, StatusBlocked:
		return true
	default:
		return false
	}
}

// SubPlanKind distinguishes an implementation item from a verification item.
// requires-evidence is structural: it equals kind == verification.
type SubPlanKind string

const (
	SubPlanImplementation SubPlanKind = "implementation"
	SubPlanVerification   SubPlanKind = "verification"
)

// SubPlanStatus is a checklist item's state. There is deliberately no "invalid"
// status; a checked verification item lacking evidence is surfaced via Attention.
type SubPlanStatus string

const (
	SubTodo       SubPlanStatus = "todo"
	SubInProgress SubPlanStatus = "in_progress"
	SubDone       SubPlanStatus = "done"
	SubBlocked    SubPlanStatus = "blocked"
)

// Attention flags a sub-plan that needs a human's eye without corrupting status.
type Attention string

const (
	AttentionNone          Attention = "none"
	AttentionNeedsEvidence Attention = "needs_evidence"
	AttentionAmbiguousID   Attention = "ambiguous_id"
	AttentionOrphaned      Attention = "orphaned"
)

// Plan is the portable plan record. Device-local execution facts (thread id,
// worktree path) are intentionally absent: they live in the desktop ledger.
type Plan struct {
	ID                      string    `json:"id"`
	OrganizationID          string    `json:"organizationId"`
	CloudRepositoryID       string    `json:"cloudRepositoryId"`
	OwnerUserID             string    `json:"ownerUserId"`
	Title                   string    `json:"title"`
	Slug                    string    `json:"slug"`
	Status                  Status    `json:"status"`
	Priority                Priority  `json:"priority"`
	Branch                  string    `json:"branch"`
	BaseCommit              *string   `json:"baseCommit,omitempty"`
	ConfirmedPlanRevisionID *string   `json:"confirmedPlanRevisionId,omitempty"`
	Version                 int64     `json:"version"`
	CreatedAt               time.Time `json:"createdAt"`
	UpdatedAt               time.Time `json:"updatedAt"`
	// Denormalized repository facts from the join, so an org member without a
	// local clone can still see which repository a plan belongs to.
	RepositoryName   string `json:"repositoryName"`
	CanonicalRemote  string `json:"canonicalRemote"`
	RepositoryOrigin string `json:"repositoryOrigin"`
}

// Priority is the portable triage signal shown on Kanban cards. `none` is an
// intentional default, not an absent field, so clients never need to infer it.
type Priority string

const (
	PriorityNone   Priority = "none"
	PriorityLow    Priority = "low"
	PriorityMedium Priority = "medium"
	PriorityHigh   Priority = "high"
	PriorityUrgent Priority = "urgent"
)

func ValidPriority(priority Priority) bool {
	return priority == PriorityNone || priority == PriorityLow || priority == PriorityMedium ||
		priority == PriorityHigh || priority == PriorityUrgent
}

type ReviewerKind string

const (
	ReviewerHuman ReviewerKind = "human"
	ReviewerAI    ReviewerKind = "ai"
)

type PlanReviewer struct {
	ID        string       `json:"id"`
	PlanID    string       `json:"planId"`
	Kind      ReviewerKind `json:"kind"`
	UserID    *string      `json:"userId,omitempty"`
	HarnessID *string      `json:"harnessId,omitempty"`
	ModelID   *string      `json:"modelId,omitempty"`
	State     string       `json:"state"`
	CreatedAt time.Time    `json:"createdAt"`
}

// CommentState is a root comment's lifecycle. A reply has no state of its own:
// resolving a thread resolves the conversation, not one line of it.
const (
	CommentOpen     = "open"
	CommentResolved = "resolved"
)

// PlanComment is one node of a comment thread. A root carries the anchor and the
// state; a reply carries ParentCommentID and nothing else structural. Depth is
// fixed at one by the database, so this type can never describe a deeper tree.
type PlanComment struct {
	ID               string     `json:"id"`
	PlanID           string     `json:"planId"`
	PlanRevisionID   string     `json:"planRevisionId"`
	ParentCommentID  *string    `json:"parentCommentId,omitempty"`
	Source           string     `json:"source"`
	AuthorUserID     *string    `json:"authorUserId,omitempty"`
	AuthorRef        string     `json:"authorRef"`
	AnchorSection    string     `json:"anchorSection"`
	AnchorSelection  string     `json:"anchorSelection"`
	Body             string     `json:"body"`
	Severity         *string    `json:"severity,omitempty"`
	SuggestedFix     *string    `json:"suggestedFix,omitempty"`
	AIRunID          *string    `json:"aiRunId,omitempty"`
	State            string     `json:"state"`
	ResolvedByUserID *string    `json:"resolvedByUserId,omitempty"`
	ResolvedAt       *time.Time `json:"resolvedAt,omitempty"`
	CreatedAt        time.Time  `json:"createdAt"`
}

// ValidCommentState reports whether a value is a settable thread state.
func ValidCommentState(state string) bool {
	return state == CommentOpen || state == CommentResolved
}

type PlanReview struct {
	ID             string    `json:"id"`
	PlanID         string    `json:"planId"`
	PlanRevisionID string    `json:"planRevisionId"`
	ReviewerUserID *string   `json:"reviewerUserId,omitempty"`
	Kind           string    `json:"kind"`
	Verdict        string    `json:"verdict"`
	AIRunID        *string   `json:"aiRunId,omitempty"`
	CreatedAt      time.Time `json:"createdAt"`
}

// Review run states. A run is admitted as queued before any harness session
// exists, so there is always a durable row to settle, and it reaches exactly one
// of the three terminal states. `stopped` is the person's own decision and is
// deliberately not a failure with a reason code standing in for one.
const (
	RunQueued    = "queued"
	RunRunning   = "running"
	RunSucceeded = "succeeded"
	RunFailed    = "failed"
	RunStopped   = "stopped"
)

// TerminalRunState reports whether a run state can never change again.
func TerminalRunState(state string) bool {
	return state == RunSucceeded || state == RunFailed || state == RunStopped
}

type PlanReviewRun struct {
	ID             string     `json:"id"`
	PlanID         string     `json:"planId"`
	BatchID        string     `json:"batchId"`
	PlanRevisionID string     `json:"planRevisionId"`
	HarnessID      string     `json:"harnessId"`
	ModelID        string     `json:"modelId"`
	ReviewerOrder  int        `json:"reviewerOrder"`
	CommentLimit   int        `json:"commentLimit"`
	State          string     `json:"state"`
	ReasonCode     *string    `json:"reasonCode,omitempty"`
	CreatedAt      time.Time  `json:"createdAt"`
	CompletedAt    *time.Time `json:"completedAt,omitempty"`
}

// Batch states. There are only two, and neither is a verdict: a batch is
// running until every run is terminal, and completed after that. Whether the
// reviewers agreed, or whether one of them failed, is answered by the run rows
// themselves. A batch-level verdict would be a second answer to that question.
const (
	BatchRunning   = "running"
	BatchCompleted = "completed"
)

// PlanReviewBatch is one user submission: one immutable input and one to three
// ordered reviewers.
//
// State and CompletedAt carry no `db` origin. They are derived from the batch's
// own runs by DeriveBatchState and are never stored, because a stored copy could
// disagree with the rows it summarizes and the copy is what the UI would show.
type PlanReviewBatch struct {
	ID              string     `json:"id"`
	OrganizationID  string     `json:"organizationId"`
	PlanID          string     `json:"planId"`
	PlanRevisionID  string     `json:"planRevisionId"`
	PlanDigest      string     `json:"planDigest"`
	CreatedByUserID string     `json:"createdByUserId"`
	CreatedAt       time.Time  `json:"createdAt"`
	State           string     `json:"state"`
	CompletedAt     *time.Time `json:"completedAt,omitempty"`
}

// DeriveBatchState computes a batch's projected state from its own runs.
//
// A batch with no runs cannot exist - admission inserts the batch and its runs
// in one transaction - but a caller that filtered the runs itself would get
// `running` forever, so an empty set is reported as completed with no time
// rather than as a review that never ends.
func DeriveBatchState(runs []PlanReviewRun) (string, *time.Time) {
	var latest *time.Time
	for i := range runs {
		if !TerminalRunState(runs[i].State) {
			return BatchRunning, nil
		}
		if at := runs[i].CompletedAt; at != nil && (latest == nil || at.After(*latest)) {
			latest = at
		}
	}
	return BatchCompleted, latest
}

// MaxBatchComments is the product ceiling on AI comments per submission, across
// every reviewer in it. The database enforces the same number independently.
const MaxBatchComments = 200

// MaxBatchReviewers is the product ceiling on reviewers per submission.
const MaxBatchReviewers = 3

// AllocateCommentLimits divides MaxBatchComments across n reviewers.
//
// Deterministic and assigned before any reviewer starts, so a reviewer that
// finishes first cannot consume the whole batch's budget and starve the others.
// The remainder goes to the earliest reviewers, producing 200, then 100 and 100,
// then 67, 67, and 66.
func AllocateCommentLimits(n int) []int {
	if n < 1 || n > MaxBatchReviewers {
		return nil
	}
	base, remainder := MaxBatchComments/n, MaxBatchComments%n
	limits := make([]int, n)
	for i := range limits {
		limits[i] = base
		if i < remainder {
			limits[i]++
		}
	}
	return limits
}

// AIReviewBatchReviewer is one ordered reviewer in a submission. The run id is
// client-reserved so admission is idempotent across a retry.
type AIReviewBatchReviewer struct {
	RunID     string
	HarnessID string
	ModelID   string
}

// AIReviewBatchInput is one complete submission. The batch id is client-reserved
// and doubles as the idempotency key, so a retry returns the same batch rather
// than starting the reviewers twice.
type AIReviewBatchInput struct {
	BatchID        string
	PlanRevisionID string
	Reviewers      []AIReviewBatchReviewer
}

type AIReviewCommentInput struct {
	ID              string
	AnchorSection   string
	AnchorSelection string
	Severity        string
	Body            string
	SuggestedFix    string
}

type AIReviewIngestInput struct {
	RunID          string
	PlanRevisionID string
	HarnessID      string
	ModelID        string
	State          string
	ReasonCode     string
	Verdict        string
	Comments       []AIReviewCommentInput
}

// SubPlan is one checklist item, keyed by its stable exec_task id.
type SubPlan struct {
	ID         string        `json:"id"`
	PlanID     string        `json:"planId"`
	ExecTaskID string        `json:"execTaskId"`
	Title      string        `json:"title"`
	Position   int           `json:"position"`
	Kind       SubPlanKind   `json:"kind"`
	Status     SubPlanStatus `json:"status"`
	Attention  Attention     `json:"attention"`
	Evidence   *string       `json:"evidence,omitempty"`
	Version    int64         `json:"version"`
	UpdatedAt  time.Time     `json:"updatedAt"`
}

// RevisionMember names one immutable document inside an aggregate snapshot.
type RevisionMember struct {
	LogicalPath        string  `json:"logicalPath"`
	DocumentRevisionID string  `json:"documentRevisionId"`
	Kind               string  `json:"kind"`
	ExecTaskID         *string `json:"execTaskId,omitempty"`
	Digest             string  `json:"digest"`
	Body               string  `json:"body,omitempty"`
}

// CreatePlanInput is the portable, client-supplied plan creation payload. The id
// is client-reserved so create and confirm are idempotent across retries.
type CreatePlanInput struct {
	ID               string
	CanonicalRemote  string // empty => local-only repository (solo visible)
	RepositoryOrigin string // "remote" | "local"
	RepositoryName   string
	Title            string
	Slug             string
	Branch           string
	BaseCommit       string
}

// ConfirmInput records one immutable snapshot and the repository state it was planned against.
type ConfirmInput struct {
	PlanRevisionID       string
	AggregateDigest      string
	TreeHash             string
	BaseBranch           string
	BaseCommit           string
	PlannedAgainstCommit string
	WorkingTreeDirty     bool
	Members              []ConfirmMember
	SubPlans             []ConfirmSubPlan
}

// ConfirmMember is one immutable document written for this revision.
type ConfirmMember struct {
	LogicalPath string
	Kind        string
	ExecTaskID  string // required when Kind == "task"
	Body        string
	Digest      string
}

// ConfirmSubPlan mirrors an implementation/verification checklist item.
type ConfirmSubPlan struct {
	ExecTaskID string
	Title      string
	Position   int
	Kind       SubPlanKind
}

// ObserveInput is a single id-keyed task transition ingested from disk.
type ObserveInput struct {
	ExecTaskID string
	Checked    bool
	Evidence   string
	Digest     string
	Source     string // "app" | "harness"
}
