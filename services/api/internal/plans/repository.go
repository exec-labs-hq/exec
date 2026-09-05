package plans

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Querier is satisfied by both a pool and a transaction so confirm can run every
// write atomically while single reads run standalone.
type Querier interface {
	Exec(context.Context, string, ...any) (pgconn.CommandTag, error)
	Query(context.Context, string, ...any) (pgx.Rows, error)
	QueryRow(context.Context, string, ...any) pgx.Row
}

// Repository is the explicit pgx persistence layer for cadence plans. It holds
// no policy: authorization lives in authz.go and orchestration in service.go.
type Repository struct{ pool *pgxpool.Pool }

// NewRepository builds a repository over the shared pool.
func NewRepository(pool *pgxpool.Pool) *Repository { return &Repository{pool: pool} }

// InTx runs fn inside one transaction, rolling back on any error or panic.
func (r *Repository) InTx(ctx context.Context, fn func(Querier) error) error {
	tx, err := r.pool.BeginTx(ctx, pgx.TxOptions{})
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if err := fn(tx); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// planSelect reads a plan joined to its cloud repository so the read model can
// name the repository even for a member without a local clone. The alias `p` is
// required by every WHERE clause below.
const planSelect = `p.id, p.organization_id, p.cloud_repository_id, p.owner_user_id,
	p.title, p.slug, p.status, p.priority, p.branch, p.base_commit,
	p.confirmed_plan_revision_id, p.version,
	p.created_at, p.updated_at,
	COALESCE(cr.display_name, ''), COALESCE(cr.canonical_remote, ''), COALESCE(cr.origin, 'remote')`

const planFrom = ` FROM plans p LEFT JOIN cloud_repositories cr ON cr.id = p.cloud_repository_id`

func scanPlan(row pgx.Row) (Plan, error) {
	var p Plan
	var status, priority string
	if err := row.Scan(&p.ID, &p.OrganizationID, &p.CloudRepositoryID, &p.OwnerUserID,
		&p.Title, &p.Slug, &status, &priority, &p.Branch, &p.BaseCommit,
		&p.ConfirmedPlanRevisionID, &p.Version,
		&p.CreatedAt, &p.UpdatedAt,
		&p.RepositoryName, &p.CanonicalRemote, &p.RepositoryOrigin); err != nil {
		return Plan{}, err
	}
	p.Status = Status(status)
	p.Priority = Priority(priority)
	return p, nil
}

// UpsertRepository resolves the cloud repository a plan belongs to. A remote
// repository is deduplicated by its canonical remote within the organization; a
// local-only repository (empty remote) always gets its own row and is solo.
func (r *Repository) UpsertRepository(ctx context.Context, q Querier, orgID string, in CreatePlanInput) (string, error) {
	remote := strings.TrimSpace(in.CanonicalRemote)
	origin := "remote"
	if in.RepositoryOrigin == "local" || remote == "" {
		origin = "local"
		remote = ""
	}
	if origin == "remote" {
		var existing string
		err := q.QueryRow(ctx,
			`SELECT id FROM cloud_repositories
			 WHERE organization_id = $1 AND canonical_remote = $2 AND deleted_at IS NULL`,
			orgID, remote).Scan(&existing)
		if err == nil {
			return existing, nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return "", err
		}
	}
	id := "repo_" + uuid.NewString()
	_, err := q.Exec(ctx,
		`INSERT INTO cloud_repositories (id, organization_id, canonical_remote, origin, display_name)
		 VALUES ($1, $2, $3, $4, $5)
		 ON CONFLICT (organization_id, canonical_remote)
		   WHERE deleted_at IS NULL AND canonical_remote <> '' DO NOTHING`,
		id, orgID, remote, origin, in.RepositoryName)
	if err != nil {
		return "", err
	}
	// Re-resolve: a concurrent create may have won the unique remote row.
	if origin == "remote" {
		var resolved string
		if err := q.QueryRow(ctx,
			`SELECT id FROM cloud_repositories
			 WHERE organization_id = $1 AND canonical_remote = $2 AND deleted_at IS NULL`,
			orgID, remote).Scan(&resolved); err != nil {
			return "", err
		}
		return resolved, nil
	}
	return id, nil
}

// CreatePlan inserts a plan row. The id is client-reserved for idempotency.
func (r *Repository) CreatePlan(ctx context.Context, q Querier, p Plan) error {
	_, err := q.Exec(ctx,
		`INSERT INTO plans (id, organization_id, cloud_repository_id, owner_user_id,
			title, slug, status, branch, base_commit, version)
		 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,1)`,
		p.ID, p.OrganizationID, p.CloudRepositoryID, p.OwnerUserID, p.Title, p.Slug,
		string(p.Status), p.Branch, nullIfEmpty(deref(p.BaseCommit)))
	return err
}

// GetPlan returns a plan scoped to its organization, or ErrNotFound.
func (r *Repository) GetPlan(ctx context.Context, orgID, planID string) (Plan, error) {
	p, err := scanPlan(r.pool.QueryRow(ctx,
		`SELECT `+planSelect+planFrom+
			` WHERE p.id = $1 AND p.organization_id = $2 AND p.deleted_at IS NULL`, planID, orgID))
	if errors.Is(err, pgx.ErrNoRows) {
		return Plan{}, ErrNotFound
	}
	return p, err
}

// ListFilter narrows the Artifacts index.
type ListFilter struct {
	CloudRepositoryID string
	Status            string
	Cursor            string
	Limit             int
}

// ListPlans returns an org's plans newest-first with keyset pagination.
func (r *Repository) ListPlans(ctx context.Context, orgID string, f ListFilter) ([]Plan, string, error) {
	limit := f.Limit
	if limit <= 0 || limit > 100 {
		limit = 50
	}
	args := []any{orgID}
	where := []string{"p.organization_id = $1", "p.deleted_at IS NULL"}
	if f.CloudRepositoryID != "" {
		args = append(args, f.CloudRepositoryID)
		where = append(where, fmt.Sprintf("p.cloud_repository_id = $%d", len(args)))
	}
	if f.Status != "" {
		args = append(args, f.Status)
		where = append(where, fmt.Sprintf("p.status = $%d", len(args)))
	}
	if f.Cursor != "" {
		at, id, err := decodeCursor(f.Cursor)
		if err != nil {
			return nil, "", ErrValidation
		}
		args = append(args, at, id)
		where = append(where, fmt.Sprintf("(p.updated_at, p.id) < ($%d, $%d)", len(args)-1, len(args)))
	}
	args = append(args, limit+1)
	query := `SELECT ` + planSelect + planFrom + ` WHERE ` + strings.Join(where, " AND ") +
		` ORDER BY p.updated_at DESC, p.id DESC LIMIT $` + strconv.Itoa(len(args))
	rows, err := r.pool.Query(ctx, query, args...)
	if err != nil {
		return nil, "", err
	}
	defer rows.Close()
	out := make([]Plan, 0, limit)
	for rows.Next() {
		p, err := scanPlan(rows)
		if err != nil {
			return nil, "", err
		}
		out = append(out, p)
	}
	if err := rows.Err(); err != nil {
		return nil, "", err
	}
	next := ""
	if len(out) > limit {
		last := out[limit-1]
		next = encodeCursor(last.UpdatedAt, last.ID)
		out = out[:limit]
	}
	return out, next, nil
}

// ListSubPlans returns a plan's checklist items in position order.
func (r *Repository) ListSubPlans(ctx context.Context, planID string) ([]SubPlan, error) {
	rows, err := r.pool.Query(ctx,
		`SELECT id, plan_id, exec_task_id, title, position, kind, status, attention,
			evidence, version, updated_at
		 FROM sub_plans WHERE plan_id = $1 ORDER BY position, id`, planID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []SubPlan{}
	for rows.Next() {
		var s SubPlan
		var kind, status, attention string
		if err := rows.Scan(&s.ID, &s.PlanID, &s.ExecTaskID, &s.Title, &s.Position,
			&kind, &status, &attention, &s.Evidence, &s.Version, &s.UpdatedAt); err != nil {
			return nil, err
		}
		s.Kind, s.Status, s.Attention = SubPlanKind(kind), SubPlanStatus(status), Attention(attention)
		out = append(out, s)
	}
	return out, rows.Err()
}

func (r *Repository) ListReviewers(ctx context.Context, planID string) ([]PlanReviewer, error) {
	rows, err := r.pool.Query(ctx, `SELECT id, plan_id, kind, user_id, harness_id, model_id, state, created_at
		FROM plan_reviewers WHERE plan_id=$1 AND state <> 'removed' ORDER BY created_at, id`, planID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []PlanReviewer{}
	for rows.Next() {
		var item PlanReviewer
		var kind string
		if err := rows.Scan(&item.ID, &item.PlanID, &kind, &item.UserID, &item.HarnessID, &item.ModelID, &item.State, &item.CreatedAt); err != nil {
			return nil, err
		}
		item.Kind = ReviewerKind(kind)
		out = append(out, item)
	}
	return out, rows.Err()
}

// ListComments returns every comment on a plan, roots and replies alike, oldest
// first so a client can assemble threads in one pass.
//
// There is deliberately no LIMIT. A review conversation is the record of what
// was raised on a plan, and a truncated record is a misleading one - the file
// this feeds, notes.md, promises to hold everything the plan holds.
func (r *Repository) ListComments(ctx context.Context, planID string) ([]PlanComment, error) {
	rows, err := r.pool.Query(ctx, `SELECT id, plan_id, plan_revision_id, parent_comment_id, source, author_user_id,
		author_ref, anchor_section, anchor_selection, body, severity, suggested_fix, ai_run_id,
		state, resolved_by_user_id, resolved_at, created_at
		FROM plan_comments WHERE plan_id=$1 ORDER BY created_at, id`, planID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []PlanComment{}
	for rows.Next() {
		var item PlanComment
		if err := rows.Scan(&item.ID, &item.PlanID, &item.PlanRevisionID, &item.ParentCommentID, &item.Source,
			&item.AuthorUserID, &item.AuthorRef, &item.AnchorSection, &item.AnchorSelection, &item.Body,
			&item.Severity, &item.SuggestedFix, &item.AIRunID, &item.State,
			&item.ResolvedByUserID, &item.ResolvedAt, &item.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, item)
	}
	return out, rows.Err()
}

func (r *Repository) ListReviews(ctx context.Context, planID string) ([]PlanReview, error) {
	rows, err := r.pool.Query(ctx, `SELECT id, plan_id, plan_revision_id, reviewer_user_id, kind, verdict, ai_run_id, created_at
		FROM plan_reviews WHERE plan_id=$1 ORDER BY created_at DESC, id DESC LIMIT 500`, planID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []PlanReview{}
	for rows.Next() {
		var item PlanReview
		if err := rows.Scan(&item.ID, &item.PlanID, &item.PlanRevisionID, &item.ReviewerUserID, &item.Kind, &item.Verdict, &item.AIRunID, &item.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, item)
	}
	return out, rows.Err()
}

func (r *Repository) ListReviewRuns(ctx context.Context, planID string) ([]PlanReviewRun, error) {
	// Lazily settle runs a dead client abandoned. This is a failsafe behind the
	// coordinator's own restart reconciliation, so keep it off the hot read path:
	// probe first and write only when a stale run actually exists, so a plain
	// plan view never amplifies into a write.
	//
	// `queued` is swept as well as `running`. An admitted run whose client died
	// before its harness session started has no other way to reach a terminal
	// state, and a batch containing it would read as running forever.
	var stale bool
	if err := r.pool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM plan_review_runs
		WHERE plan_id=$1 AND state IN ('queued','running')
		  AND created_at < now() - interval '15 minutes')`, planID).Scan(&stale); err != nil {
		return nil, err
	}
	if stale {
		if _, err := r.pool.Exec(ctx, `UPDATE plan_review_runs
			SET state='failed', reason_code='review_interrupted', completed_at=now()
			WHERE plan_id=$1 AND state IN ('queued','running')
			  AND created_at < now() - interval '15 minutes'`, planID); err != nil {
			return nil, err
		}
	}
	rows, err := r.pool.Query(ctx, `SELECT id, plan_id, batch_id, plan_revision_id, harness_id, model_id,
		reviewer_order, comment_limit, state, reason_code, created_at, completed_at
		FROM plan_review_runs WHERE plan_id=$1
		ORDER BY created_at DESC, id DESC LIMIT $2`,
		planID, reviewBatchHistoryLimit*MaxBatchReviewers)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []PlanReviewRun{}
	for rows.Next() {
		var item PlanReviewRun
		if err := rows.Scan(&item.ID, &item.PlanID, &item.BatchID, &item.PlanRevisionID,
			&item.HarnessID, &item.ModelID, &item.ReviewerOrder, &item.CommentLimit,
			&item.State, &item.ReasonCode, &item.CreatedAt, &item.CompletedAt); err != nil {
			return nil, err
		}
		out = append(out, item)
	}
	return out, rows.Err()
}

// ListReviewBatches reads recent submissions for one plan, newest first.
//
// The rows are returned without State or CompletedAt. Those are derived from the
// runs by the service, which already holds both lists, so the projection is
// computed exactly once and never diverges between two queries.
// reviewBatchHistoryLimit bounds how far back one plan's review history is
// projected. The run window below is derived from it rather than chosen
// separately: a batch whose runs fell outside a smaller window would project as
// a submission with no reviewers, which reads as a completed review that nobody
// ran.
const reviewBatchHistoryLimit = 50

func (r *Repository) ListReviewBatches(ctx context.Context, planID string) ([]PlanReviewBatch, error) {
	rows, err := r.pool.Query(ctx, `SELECT id, organization_id, plan_id, plan_revision_id,
		plan_digest, created_by_user_id, created_at
		FROM plan_review_batches WHERE plan_id=$1
		ORDER BY created_at DESC, id DESC LIMIT $2`, planID, reviewBatchHistoryLimit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []PlanReviewBatch{}
	for rows.Next() {
		var item PlanReviewBatch
		if err := rows.Scan(&item.ID, &item.OrganizationID, &item.PlanID, &item.PlanRevisionID,
			&item.PlanDigest, &item.CreatedByUserID, &item.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, item)
	}
	return out, rows.Err()
}

// AdmitAIReviewBatch inserts one batch and all of its queued runs atomically.
//
// Every reviewer gets a durable row before any harness session exists, so a run
// can never start without a row to settle it, and a crash between the two
// leaves a queued row the reconciler can find rather than an invisible session.
//
// The plan digest is read from the revision inside the transaction rather than
// accepted from the caller. A client cannot then attribute a review to content
// the server never confirmed.
func (r *Repository) AdmitAIReviewBatch(
	ctx context.Context, orgID, actorUserID, planID string, in AIReviewBatchInput,
	limits []int, operationKey, requestHash string,
) error {
	return r.InTx(ctx, func(q Querier) error {
		replayed, err := claimPlanOperation(ctx, q, operationKey, planID, "ai_review.batch", requestHash)
		if err != nil || replayed {
			return err
		}
		// The revision must be this plan's, and it must be the one the plan is
		// currently confirmed at. Reviewing a superseded revision would produce
		// comments anchored to text the person can no longer see.
		var confirmed bool
		if err := q.QueryRow(ctx, `SELECT p.confirmed_plan_revision_id = $2
			FROM plans p JOIN plan_revisions r ON r.id = $2 AND r.plan_id = p.id
			WHERE p.id = $1 AND p.organization_id = $3`, planID, in.PlanRevisionID, orgID).Scan(&confirmed); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return ErrValidation
			}
			return err
		}
		if !confirmed {
			return ErrValidation
		}
		tag, err := q.Exec(ctx, `INSERT INTO plan_review_batches
			(id, organization_id, plan_id, plan_revision_id, plan_digest, created_by_user_id)
			SELECT $1, $2, $3, $4, r.aggregate_digest, $5
			FROM plan_revisions r WHERE r.id = $4 AND r.plan_id = $3
			ON CONFLICT (id) DO NOTHING`,
			in.BatchID, orgID, planID, in.PlanRevisionID, actorUserID)
		if err != nil {
			return asValidationError(err)
		}
		if tag.RowsAffected() == 0 {
			// The idempotency claim above already returned for an identical
			// replay, so reaching here means this batch id belongs to a
			// different submission.
			return ErrValidation
		}
		for i, reviewer := range in.Reviewers {
			if _, err := q.Exec(ctx, `INSERT INTO plan_review_runs
				(id, plan_id, batch_id, plan_revision_id, harness_id, model_id,
				 reviewer_order, comment_limit, state)
				VALUES($1,$2,$3,$4,$5,$6,$7,$8,'queued')`,
				reviewer.RunID, planID, in.BatchID, in.PlanRevisionID,
				reviewer.HarnessID, reviewer.ModelID, i, limits[i]); err != nil {
				return asValidationError(err)
			}
		}
		return finishPlanOperation(ctx, q, operationKey)
	})
}

// StartAIReviewRun moves one admitted run from queued to running.
//
// The compare-and-set is the whole point: it is called after Harness Host
// accepted a session, and it must not resurrect a run that Stop or a timeout
// already settled while admission was in flight. A run that is already running
// is reported as started, because that is an idempotent retry, not a conflict.
func (r *Repository) StartAIReviewRun(ctx context.Context, planID, runID string) error {
	tag, err := r.pool.Exec(ctx, `UPDATE plan_review_runs SET state='running'
		WHERE id=$1 AND plan_id=$2 AND state='queued'`, runID, planID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 1 {
		return nil
	}
	var state string
	if err := r.pool.QueryRow(ctx, `SELECT state FROM plan_review_runs WHERE id=$1 AND plan_id=$2`,
		runID, planID).Scan(&state); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		return err
	}
	if state == RunRunning {
		return nil
	}
	return ErrValidation
}

// ConfirmedPlanBody returns only the current immutable plan.md document. It is
// intentionally separate from drafts: teammates without a local worktree may
// read the confirmed snapshot but never receive another user's mutable draft.
func (r *Repository) ConfirmedPlanBody(ctx context.Context, planID string) (*string, error) {
	var body string
	err := r.pool.QueryRow(ctx,
		`SELECT d.body
		 FROM plans p
		 JOIN plan_revision_members m
		   ON m.plan_id = p.id AND m.plan_revision_id = p.confirmed_plan_revision_id
		 JOIN plan_document_revisions d
		   ON d.plan_id = m.plan_id AND d.id = m.document_revision_id
		 WHERE p.id = $1 AND m.logical_path = 'plan.md' AND d.kind = 'plan'`,
		planID,
	).Scan(&body)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &body, nil
}

// Confirm stores an immutable snapshot. It is idempotent by PlanRevisionID:
// re-confirming the same revision is a no-op, so a retry after a failed index
// never duplicates rows.
func (r *Repository) Confirm(ctx context.Context, planID string, in ConfirmInput, actorUserID string) error {
	return r.InTx(ctx, func(q Querier) error {
		var exists bool
		if err := q.QueryRow(ctx, `SELECT true FROM plan_revisions WHERE id = $1`, in.PlanRevisionID).
			Scan(&exists); err == nil && exists {
			return nil // already indexed; idempotent retry
		} else if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return err
		}

		var seq int
		if err := q.QueryRow(ctx,
			`SELECT COALESCE(MAX(seq),0)+1 FROM plan_revisions WHERE plan_id = $1`, planID).
			Scan(&seq); err != nil {
			return err
		}
		if _, err := q.Exec(ctx,
			`INSERT INTO plan_revisions (
			 id, plan_id, seq, aggregate_digest, tree_hash, source, actor_user_id,
			 base_branch, base_commit, planned_against_commit, working_tree_dirty)
			 VALUES ($1,$2,$3,$4,$5,'app',$6,$7,$8,$9,$10)`,
			in.PlanRevisionID, planID, seq, in.AggregateDigest, in.TreeHash, actorUserID,
			in.BaseBranch, in.BaseCommit, in.PlannedAgainstCommit, in.WorkingTreeDirty); err != nil {
			return err
		}

		for _, m := range in.Members {
			execTaskID := nullIfEmpty(m.ExecTaskID)
			docSeq, err := nextDocSeq(ctx, q, planID, m.Kind, m.ExecTaskID)
			if err != nil {
				return err
			}
			docID := "doc_" + uuid.NewString()
			if _, err := q.Exec(ctx,
				`INSERT INTO plan_document_revisions
					(id, plan_id, kind, exec_task_id, seq, body, digest, source, actor_user_id)
				 VALUES ($1,$2,$3,$4,$5,$6,$7,'app',$8)`,
				docID, planID, m.Kind, execTaskID, docSeq, m.Body, m.Digest, actorUserID); err != nil {
				return err
			}
			if _, err := q.Exec(ctx,
				`INSERT INTO plan_revision_members (plan_id, plan_revision_id, logical_path, document_revision_id)
				 VALUES ($1,$2,$3,$4)`,
				planID, in.PlanRevisionID, m.LogicalPath, docID); err != nil {
				return err
			}
		}

		for _, s := range in.SubPlans {
			id := "sub_" + uuid.NewString()
			if _, err := q.Exec(ctx,
				`INSERT INTO sub_plans (id, plan_id, exec_task_id, title, position, kind)
				 VALUES ($1,$2,$3,$4,$5,$6)
				 ON CONFLICT (plan_id, exec_task_id) DO UPDATE
				   SET title = EXCLUDED.title, position = EXCLUDED.position,
				       kind = EXCLUDED.kind, updated_at = now()`,
				id, planID, s.ExecTaskID, s.Title, s.Position, string(s.Kind)); err != nil {
				return err
			}
		}

		if _, err := q.Exec(ctx,
			`UPDATE plans SET confirmed_plan_revision_id = $1,
				version = version + 1,
				status = CASE WHEN status = 'planning' THEN 'in_progress' ELSE status END,
				updated_at = now()
			 WHERE id = $2`, in.PlanRevisionID, planID); err != nil {
			return err
		}
		_, err := q.Exec(ctx,
			`INSERT INTO plan_exec_sync (plan_id, last_indexed_plan_revision_id, last_indexed_tree_hash, drift_state, synced_at)
			 VALUES ($1,$2,$3,'in_sync',now())
			 ON CONFLICT (plan_id) DO UPDATE
			   SET last_indexed_plan_revision_id = EXCLUDED.last_indexed_plan_revision_id,
			       last_indexed_tree_hash = EXCLUDED.last_indexed_tree_hash,
			       drift_state = 'in_sync', synced_at = now()`,
			planID, in.PlanRevisionID, in.TreeHash)
		return err
	})
}

// Observe ingests one id-keyed transition. It updates and audits ONLY on a real
// state change, and reports whether a transition occurred.
func (r *Repository) Observe(ctx context.Context, planID string, in ObserveInput, actorUserID string) (bool, error) {
	transitioned := false
	err := r.InTx(ctx, func(q Querier) error {
		var id, kind, status, attention string
		err := q.QueryRow(ctx,
			`SELECT id, kind, status, attention FROM sub_plans
			 WHERE plan_id = $1 AND exec_task_id = $2 FOR UPDATE`, planID, in.ExecTaskID).
			Scan(&id, &kind, &status, &attention)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil // unknown id during ingest: never silently create a sub-plan
		}
		if err != nil {
			return err
		}
		newStatus, newAttention := reconcile(SubPlanKind(kind), in.Checked, in.Evidence)
		if string(newStatus) == status && string(newAttention) == attention {
			return nil
		}
		source := in.Source
		if source != "app" && source != "harness" {
			source = "harness"
		}
		if _, err := q.Exec(ctx,
			`UPDATE sub_plans SET status = $1, attention = $2, evidence = $3,
				last_source = $4, checked_by = $5, version = version + 1, updated_at = now()
			 WHERE id = $6`,
			string(newStatus), string(newAttention), nullIfEmpty(in.Evidence), source, actorUserID, id); err != nil {
			return err
		}
		obsID := "obs_" + uuid.NewString()
		if _, err := q.Exec(ctx,
			`INSERT INTO sub_plan_observations
				(id, sub_plan_id, from_status, to_status, attention, source, actor_user_id, digest)
			 VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
			obsID, id, status, string(newStatus), string(newAttention), source, actorUserID, in.Digest); err != nil {
			return err
		}
		transitioned = true
		return nil
	})
	return transitioned, err
}

// SetPriority updates one triage fact under the same version and idempotency
// contract as other plan settings. The returned detail is fetched by the
// handler after this transaction commits.
func (r *Repository) SetPriority(ctx context.Context, planID string, priority Priority, expectedVersion int64, operationKey, requestHash string) error {
	return r.InTx(ctx, func(q Querier) error {
		replayed, err := claimPlanOperation(ctx, q, operationKey, planID, "priority.update", requestHash)
		if err != nil || replayed {
			return err
		}
		tag, err := q.Exec(ctx, `UPDATE plans SET priority=$1, version=version+1, updated_at=now()
			WHERE id=$2 AND version=$3 AND deleted_at IS NULL`, priority, planID, expectedVersion)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return ErrVersionConflict
		}
		return finishPlanOperation(ctx, q, operationKey)
	})
}

// AddHumanComment records a root comment or a reply. Depth, plan agreement, and
// reply shape are enforced by the database trigger and CHECKs, so a malformed
// reply fails here even if a future caller forgets to validate it.
//
// A retried insert with the same id must describe the same comment. That is the
// difference between an idempotent retry and a client quietly overwriting one
// person's words with another's.
func (r *Repository) AddHumanComment(ctx context.Context, comment PlanComment, operationKey, requestHash string) error {
	return r.InTx(ctx, func(q Querier) error {
		replayed, err := claimPlanOperation(ctx, q, operationKey, comment.PlanID, "comment.add", requestHash)
		if err != nil || replayed {
			return err
		}
		tag, err := q.Exec(ctx, `INSERT INTO plan_comments
		(id,plan_id,plan_revision_id,parent_comment_id,section_id,selected_text,body,author_user_id,state,
		 source,author_ref,anchor_section,anchor_selection)
		VALUES($1,$2,$3,$4,$5,$6,$7,$8,'open','human',$8,$5,$6) ON CONFLICT(id) DO NOTHING`,
			comment.ID, comment.PlanID, comment.PlanRevisionID, comment.ParentCommentID,
			comment.AnchorSection, comment.AnchorSelection, comment.Body, comment.AuthorUserID)
		if err != nil {
			return asValidationError(err)
		}
		if tag.RowsAffected() == 0 {
			var matches bool
			if err := q.QueryRow(ctx, `SELECT plan_id=$2 AND plan_revision_id=$3 AND author_user_id=$4
				AND anchor_section=$5 AND anchor_selection=$6 AND body=$7
				AND parent_comment_id IS NOT DISTINCT FROM $8 FROM plan_comments WHERE id=$1`,
				comment.ID, comment.PlanID, comment.PlanRevisionID, comment.AuthorUserID,
				comment.AnchorSection, comment.AnchorSelection, comment.Body, comment.ParentCommentID).Scan(&matches); err != nil {
				if errors.Is(err, pgx.ErrNoRows) {
					return ErrValidation
				}
				return err
			}
			if !matches {
				return ErrValidation
			}
		}
		return finishPlanOperation(ctx, q, operationKey)
	})
}

// SetCommentState resolves or reopens one root thread. Resolution is stamped
// with its author and time in the same statement that changes the state, so the
// two can never disagree.
//
// The WHERE clause carries the invariants: only a root, only a human comment.
// A statement that matches nothing is a validation failure, never a silent
// success, because a caller that resolved nothing must not be told it did.
func (r *Repository) SetCommentState(ctx context.Context, planID, commentID, state, actorUserID, operationKey, requestHash string) error {
	return r.InTx(ctx, func(q Querier) error {
		replayed, err := claimPlanOperation(ctx, q, operationKey, planID, "comment.state", requestHash)
		if err != nil || replayed {
			return err
		}
		tag, err := q.Exec(ctx, `UPDATE plan_comments
			SET state=$3,
			    resolved_by_user_id=CASE WHEN $3='resolved' THEN $4::text ELSE NULL END,
			    resolved_at=CASE WHEN $3='resolved' THEN now() ELSE NULL END
			WHERE id=$1 AND plan_id=$2 AND parent_comment_id IS NULL AND source='human'`,
			commentID, planID, state, actorUserID)
		if err != nil {
			return asValidationError(err)
		}
		if tag.RowsAffected() == 0 {
			return ErrCommentNotFound
		}
		return finishPlanOperation(ctx, q, operationKey)
	})
}

// asValidationError maps the database's own thread invariants - depth, reply
// shape, and referential integrity - onto the domain's validation error, so a
// client sees "that request could not be completed" rather than an internal
// error for input the schema legitimately refused.
func asValidationError(err error) error {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) {
		switch pgErr.Code {
		case "23514", "23503", "23502": // check, foreign key, not null
			return ErrValidation
		}
	}
	return err
}

func (r *Repository) IngestAIReview(ctx context.Context, orgID, planID string, in AIReviewIngestInput, operationKey, requestHash string) error {
	return r.InTx(ctx, func(q Querier) error {
		replayed, err := claimPlanOperation(ctx, q, operationKey, planID, "ai_review."+in.State, requestHash)
		if err != nil || replayed {
			return err
		}
		var revisionPlanID string
		if err := q.QueryRow(ctx, `SELECT plan_id FROM plan_revisions WHERE id=$1`, in.PlanRevisionID).Scan(&revisionPlanID); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return ErrValidation
			}
			return err
		}
		if revisionPlanID != planID {
			return ErrValidation
		}

		if err := ensureReviewRunBatch(ctx, q, orgID, planID, in); err != nil {
			return err
		}

		completed := TerminalRunState(in.State)
		// The compare-and-set is the exactly-once rule. A run may settle from
		// queued or running, and an identical replay is accepted, but a terminal
		// run can never be rewritten into a different outcome: whichever of
		// success, Stop, and timeout commits first is the answer.
		tag, err := q.Exec(ctx, `INSERT INTO plan_review_runs
			(id,plan_id,batch_id,plan_revision_id,harness_id,model_id,
			 reviewer_order,comment_limit,state,reason_code,completed_at)
			VALUES($1,$2,$9,$3,$4,$5,0,$10,$6,$7,CASE WHEN $8 THEN now() ELSE NULL END)
			ON CONFLICT(id) DO UPDATE SET
				state=EXCLUDED.state,
				reason_code=EXCLUDED.reason_code,
				completed_at=EXCLUDED.completed_at
			WHERE plan_review_runs.plan_id=EXCLUDED.plan_id
			  AND plan_review_runs.plan_revision_id=EXCLUDED.plan_revision_id
			  AND plan_review_runs.harness_id=EXCLUDED.harness_id
			  AND plan_review_runs.model_id=EXCLUDED.model_id
			  AND (plan_review_runs.state IN ('queued','running')
			       OR plan_review_runs.state=EXCLUDED.state)`,
			in.RunID, planID, in.PlanRevisionID, in.HarnessID, in.ModelID, in.State,
			nullIfEmpty(in.ReasonCode), completed, compatibilityBatchID(in.RunID), MaxBatchComments)
		if err != nil {
			return asValidationError(err)
		}
		if tag.RowsAffected() == 0 {
			return ErrValidation
		}
		if !completed {
			return finishPlanOperation(ctx, q, operationKey)
		}
		if _, err := q.Exec(ctx, `DELETE FROM plan_comments WHERE ai_run_id=$1`, in.RunID); err != nil {
			return err
		}
		if _, err := q.Exec(ctx, `DELETE FROM plan_reviews WHERE ai_run_id=$1`, in.RunID); err != nil {
			return err
		}
		if in.State != RunSucceeded {
			return finishPlanOperation(ctx, q, operationKey)
		}

		_, err = q.Exec(ctx, `INSERT INTO plan_reviewers(id,plan_id,kind,harness_id,model_id,state)
			VALUES($1,$2,'ai',$3,$4,'active')
			ON CONFLICT(plan_id,harness_id,model_id) WHERE kind='ai' DO UPDATE SET state='active'`,
			stableAIID("reviewer", planID, in.HarnessID, in.ModelID), planID, in.HarnessID, in.ModelID)
		if err != nil {
			return err
		}
		for _, comment := range in.Comments {
			var suggested any
			if comment.SuggestedFix != "" {
				suggested = comment.SuggestedFix
			}
			if _, err := q.Exec(ctx, `INSERT INTO plan_comments
				(id,plan_id,plan_revision_id,section_id,selected_text,body,source,author_ref,
				 anchor_section,anchor_selection,severity,suggested_fix,ai_run_id,state)
				VALUES($1,$2,$3,$4,$5,$6,'ai',$7,$4,$5,$8,$9,$10,'open')`,
				stableAIID("comment", in.RunID, comment.ID), planID, in.PlanRevisionID,
				comment.AnchorSection, comment.AnchorSelection, comment.Body,
				in.HarnessID+":"+in.ModelID, comment.Severity, suggested, in.RunID); err != nil {
				// The run's comment allotment is a database trigger, so an
				// over-quota reviewer arrives as a check violation. It is bad
				// input, not a server fault, and the whole transaction rolls
				// back, so nothing partial is ever stored.
				return asValidationError(err)
			}
		}
		_, err = q.Exec(ctx, `INSERT INTO plan_reviews
			(id,plan_id,plan_revision_id,reviewer_user_id,state,kind,verdict,ai_run_id)
			VALUES($1,$2,$3,NULL,'commented','ai',$4,$5)`,
			stableAIID("review", in.RunID), planID, in.PlanRevisionID, in.Verdict, in.RunID)
		if err != nil {
			return err
		}
		return finishPlanOperation(ctx, q, operationKey)
	})
}

// compatibilityBatchID names the one-run batch that wraps a single-run start
// from a client that predates batch admission.
//
// It is derived from the run id rather than random, so the wrapper is created
// once no matter how many times a retry re-enters this path.
func compatibilityBatchID(runID string) string {
	digest := sha256.Sum256([]byte("compat-batch\x00" + runID))
	return fmt.Sprintf("batch_c%x", digest[:16])
}

// ensureReviewRunBatch guarantees the run about to be written has a batch.
//
// A run admitted through batch admission already has one and this does nothing.
// A single-run start from an older desktop has none, so it gets a one-run
// compatibility batch with the historical full allotment. That keeps the schema
// invariant true during the one release where both clients exist, without the
// old client learning anything about batches.
func ensureReviewRunBatch(ctx context.Context, q Querier, orgID, planID string, in AIReviewIngestInput) error {
	var exists bool
	if err := q.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM plan_review_runs WHERE id=$1)`,
		in.RunID).Scan(&exists); err != nil {
		return err
	}
	if exists {
		return nil
	}
	_, err := q.Exec(ctx, `INSERT INTO plan_review_batches
		(id, organization_id, plan_id, plan_revision_id, plan_digest, created_by_user_id)
		SELECT $1, $2, $3, $4, r.aggregate_digest, p.owner_user_id
		FROM plan_revisions r JOIN plans p ON p.id = r.plan_id
		WHERE r.id = $4 AND r.plan_id = $3
		ON CONFLICT (id) DO NOTHING`,
		compatibilityBatchID(in.RunID), orgID, planID, in.PlanRevisionID)
	return asValidationError(err)
}

func stableAIID(kind string, parts ...string) string {
	digest := sha256.Sum256([]byte(strings.Join(parts, "\x00")))
	return kind + "_" + fmt.Sprintf("%x", digest[:16])
}

func claimPlanOperation(ctx context.Context, q Querier, key, planID, kind, requestHash string) (bool, error) {
	if key == "" || len(key) > 128 {
		return false, ErrValidation
	}
	tag, err := q.Exec(ctx, `INSERT INTO plan_operations(idempotency_key,plan_id,kind,request_hash,state)
		VALUES($1,$2,$3,$4,'pending') ON CONFLICT(idempotency_key) DO NOTHING`, key, planID, kind, requestHash)
	if err != nil {
		return false, err
	}
	if tag.RowsAffected() == 1 {
		return false, nil
	}
	var storedPlan, storedKind, storedHash, state string
	if err := q.QueryRow(ctx, `SELECT plan_id,kind,request_hash,state FROM plan_operations
		WHERE idempotency_key=$1 FOR UPDATE`, key).Scan(&storedPlan, &storedKind, &storedHash, &state); err != nil {
		return false, err
	}
	if storedPlan != planID || storedKind != kind || storedHash != requestHash {
		return false, ErrValidation
	}
	return state == "succeeded", nil
}

func finishPlanOperation(ctx context.Context, q Querier, key string) error {
	_, err := q.Exec(ctx, `UPDATE plan_operations SET state='succeeded' WHERE idempotency_key=$1`, key)
	return err
}

// nextDocSeq computes the next append-only sequence for a document identity,
// treating a non-task document's NULL exec_task_id correctly.
func nextDocSeq(ctx context.Context, q Querier, planID, kind, execTaskID string) (int, error) {
	var seq int
	var err error
	if execTaskID == "" {
		err = q.QueryRow(ctx,
			`SELECT COALESCE(MAX(seq),0)+1 FROM plan_document_revisions
			 WHERE plan_id = $1 AND kind = $2 AND exec_task_id IS NULL`, planID, kind).Scan(&seq)
	} else {
		err = q.QueryRow(ctx,
			`SELECT COALESCE(MAX(seq),0)+1 FROM plan_document_revisions
			 WHERE plan_id = $1 AND kind = $2 AND exec_task_id = $3`, planID, kind, execTaskID).Scan(&seq)
	}
	return seq, err
}

// reconcile derives the sub-plan state from a checkbox and evidence. Verification
// items require evidence: a checked verification without it is surfaced as
// needs_evidence and is NOT counted done.
func reconcile(kind SubPlanKind, checked bool, evidence string) (SubPlanStatus, Attention) {
	needsEvidence := kind == SubPlanVerification
	switch {
	case checked && (!needsEvidence || strings.TrimSpace(evidence) != ""):
		return SubDone, AttentionNone
	case checked && needsEvidence:
		return SubInProgress, AttentionNeedsEvidence
	default:
		return SubTodo, AttentionNone
	}
}

func nullIfEmpty(s string) any {
	if s == "" {
		return nil
	}
	return s
}

func deref(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

func encodeCursor(at time.Time, id string) string {
	return base64.RawURLEncoding.EncodeToString([]byte(strconv.FormatInt(at.UnixNano(), 10) + ":" + id))
}

func decodeCursor(cursor string) (time.Time, string, error) {
	raw, err := base64.RawURLEncoding.DecodeString(cursor)
	if err != nil {
		return time.Time{}, "", err
	}
	parts := strings.SplitN(string(raw), ":", 2)
	if len(parts) != 2 {
		return time.Time{}, "", errors.New("malformed cursor")
	}
	nanos, err := strconv.ParseInt(parts[0], 10, 64)
	if err != nil {
		return time.Time{}, "", err
	}
	return time.Unix(0, nanos).UTC(), parts[1], nil
}
