package plans

import (
	"context"
	"errors"
	"strconv"
	"testing"
	"time"
)

// succeededReview builds a minimal valid succeeded ingest for a plan revision.
func succeededReview(p seededPlan, verdict string, comments ...AIReviewCommentInput) AIReviewIngestInput {
	return AIReviewIngestInput{
		RunID:          "run_t" + uniqueSuffix(),
		PlanRevisionID: p.revisionID,
		HarnessID:      "codex",
		ModelID:        "gpt-5",
		State:          "succeeded",
		Verdict:        verdict,
		Comments:       comments,
	}
}

func planVersion(t *testing.T, svc *Service, orgID, planID string) int64 {
	t.Helper()
	detail, err := svc.GetPlan(context.Background(), orgID, planID)
	if err != nil {
		t.Fatal(err)
	}
	return detail.Plan.Version
}

func key(prefix string) string { return prefix + "-" + uniqueSuffix() }

func TestIngestAIReviewPersistsAdvisoryCommentsButNeverApproves(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	owner := seedUser(t, pool)
	org := seedOrganization(t, pool)
	svc := newTestService(t, pool)
	p := seedConfirmedPlan(t, svc, org, owner)

	in := succeededReview(p, "changes_requested", AIReviewCommentInput{
		ID: "c1", AnchorSection: "Reliability", AnchorSelection: "retry forever",
		Severity: "high", Body: "Bound the retry budget.", SuggestedFix: "Cap at five attempts.",
	})
	if err := svc.IngestAIReview(ctx, org, owner, p.planID, in, in.RunID+"-succeeded"); err != nil {
		t.Fatalf("ingest = %v", err)
	}

	if got := countRows(t, pool, `SELECT count(*) FROM plan_review_runs WHERE id=$1 AND state='succeeded'`, in.RunID); got != 1 {
		t.Fatalf("succeeded run rows = %d, want 1", got)
	}
	if got := countRows(t, pool, `SELECT count(*) FROM plan_comments WHERE ai_run_id=$1 AND source='ai' AND severity='high'`, in.RunID); got != 1 {
		t.Fatalf("ai comment rows = %d, want 1", got)
	}
	if got := countRows(t, pool, `SELECT count(*) FROM plan_reviews WHERE ai_run_id=$1 AND kind='ai' AND verdict='changes_requested'`, in.RunID); got != 1 {
		t.Fatalf("ai review rows = %d, want 1", got)
	}
	if got := countRows(t, pool, `SELECT count(*) FROM plan_reviewers WHERE plan_id=$1 AND kind='ai' AND state='active'`, p.planID); got != 1 {
		t.Fatalf("ai reviewer rows = %d, want 1", got)
	}
	// AI review is advisory: it records comments and a verdict, and nothing it
	// writes may present itself as a human decision about the plan.
	if got := countRows(t, pool, `SELECT count(*) FROM plan_comments WHERE plan_id=$1 AND source='human'`, p.planID); got != 0 {
		t.Fatalf("human comment rows after AI review = %d, want 0", got)
	}
}

func TestIngestAIReviewRejectsRevisionFromAnotherPlan(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	owner := seedUser(t, pool)
	org := seedOrganization(t, pool)
	svc := newTestService(t, pool)
	target := seedConfirmedPlan(t, svc, org, owner)
	other := seedConfirmedPlan(t, svc, org, owner)

	// A run whose revision belongs to another plan must be rejected before any
	// row is written, so untrusted output can never mis-attach to a plan.
	in := succeededReview(other, "approved")
	err := svc.IngestAIReview(ctx, org, owner, target.planID, in, in.RunID+"-succeeded")
	if !errors.Is(err, ErrValidation) {
		t.Fatalf("cross-plan ingest err = %v, want ErrValidation", err)
	}
	if got := countRows(t, pool, `SELECT count(*) FROM plan_review_runs WHERE id=$1`, in.RunID); got != 0 {
		t.Fatalf("run rows after rejected ingest = %d, want 0", got)
	}
}

func TestIngestAIReviewRunCannotLeaveTerminalState(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	owner := seedUser(t, pool)
	org := seedOrganization(t, pool)
	svc := newTestService(t, pool)
	p := seedConfirmedPlan(t, svc, org, owner)

	runID := "run_t" + uniqueSuffix()
	start := AIReviewIngestInput{RunID: runID, PlanRevisionID: p.revisionID, HarnessID: "codex", ModelID: "gpt-5", State: "running"}
	if err := svc.IngestAIReview(ctx, org, owner, p.planID, start, runID+"-running"); err != nil {
		t.Fatal(err)
	}
	fail := AIReviewIngestInput{RunID: runID, PlanRevisionID: p.revisionID, HarnessID: "codex", ModelID: "gpt-5", State: "failed", ReasonCode: "output_unreadable"}
	if err := svc.IngestAIReview(ctx, org, owner, p.planID, fail, runID+"-failed"); err != nil {
		t.Fatal(err)
	}

	// A terminal (failed) run must never be reopened as succeeded by a late,
	// duplicate, or replayed delivery under the same run id.
	late := AIReviewIngestInput{RunID: runID, PlanRevisionID: p.revisionID, HarnessID: "codex", ModelID: "gpt-5", State: "succeeded", Verdict: "approved"}
	err := svc.IngestAIReview(ctx, org, owner, p.planID, late, runID+"-succeeded")
	if !errors.Is(err, ErrValidation) {
		t.Fatalf("reopening a failed run err = %v, want ErrValidation", err)
	}
	if got := countRows(t, pool, `SELECT count(*) FROM plan_review_runs WHERE id=$1 AND state='failed'`, runID); got != 1 {
		t.Fatalf("run must remain failed; matching rows = %d", got)
	}
	if got := countRows(t, pool, `SELECT count(*) FROM plan_comments WHERE ai_run_id=$1`, runID); got != 0 {
		t.Fatalf("comments after blocked reopen = %d, want 0", got)
	}
}

func TestIngestAIReviewRunGuardsHarnessAndModelIdentity(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	owner := seedUser(t, pool)
	org := seedOrganization(t, pool)
	svc := newTestService(t, pool)
	p := seedConfirmedPlan(t, svc, org, owner)

	runID := "run_t" + uniqueSuffix()
	start := AIReviewIngestInput{RunID: runID, PlanRevisionID: p.revisionID, HarnessID: "codex", ModelID: "gpt-5", State: "running"}
	if err := svc.IngestAIReview(ctx, org, owner, p.planID, start, runID+"-running"); err != nil {
		t.Fatal(err)
	}
	// A completion claiming a different harness/model than the started run must
	// not settle it: identity is bound at start.
	mismatch := AIReviewIngestInput{RunID: runID, PlanRevisionID: p.revisionID, HarnessID: "claude", ModelID: "opus", State: "succeeded", Verdict: "approved"}
	err := svc.IngestAIReview(ctx, org, owner, p.planID, mismatch, runID+"-succeeded")
	if !errors.Is(err, ErrValidation) {
		t.Fatalf("identity-mismatch completion err = %v, want ErrValidation", err)
	}
	if got := countRows(t, pool, `SELECT count(*) FROM plan_review_runs WHERE id=$1 AND state='running'`, runID); got != 1 {
		t.Fatalf("run must remain running; matching rows = %d", got)
	}
}

func TestIngestAIReviewReplayIsIdempotent(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	owner := seedUser(t, pool)
	org := seedOrganization(t, pool)
	svc := newTestService(t, pool)
	p := seedConfirmedPlan(t, svc, org, owner)

	in := succeededReview(p, "changes_requested", AIReviewCommentInput{
		ID: "c1", AnchorSection: "A", AnchorSelection: "x", Severity: "low", Body: "one",
	})
	opKey := in.RunID + "-succeeded"
	if err := svc.IngestAIReview(ctx, org, owner, p.planID, in, opKey); err != nil {
		t.Fatal(err)
	}
	// A retry under the same idempotency key and identical input is a no-op.
	if err := svc.IngestAIReview(ctx, org, owner, p.planID, in, opKey); err != nil {
		t.Fatalf("replay = %v, want nil", err)
	}
	if got := countRows(t, pool, `SELECT count(*) FROM plan_comments WHERE ai_run_id=$1`, in.RunID); got != 1 {
		t.Fatalf("comment rows after replay = %d, want exactly 1", got)
	}
	if got := countRows(t, pool, `SELECT count(*) FROM plan_reviews WHERE ai_run_id=$1`, in.RunID); got != 1 {
		t.Fatalf("review rows after replay = %d, want exactly 1", got)
	}
}

func TestIngestAIReviewIdempotencyKeyConflictIsRejected(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	owner := seedUser(t, pool)
	org := seedOrganization(t, pool)
	svc := newTestService(t, pool)
	p := seedConfirmedPlan(t, svc, org, owner)

	first := succeededReview(p, "approved")
	opKey := first.RunID + "-succeeded"
	if err := svc.IngestAIReview(ctx, org, owner, p.planID, first, opKey); err != nil {
		t.Fatal(err)
	}
	// Reusing the same key with a different payload must be a hard conflict, not
	// a silent replay of the first request.
	second := first
	second.Verdict = "changes_requested"
	err := svc.IngestAIReview(ctx, org, owner, p.planID, second, opKey)
	if !errors.Is(err, ErrValidation) {
		t.Fatalf("key reuse with new input err = %v, want ErrValidation", err)
	}
}

func TestIngestAIReviewFailedRunRecordsReasonWithoutComments(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	owner := seedUser(t, pool)
	org := seedOrganization(t, pool)
	svc := newTestService(t, pool)
	p := seedConfirmedPlan(t, svc, org, owner)

	fail := AIReviewIngestInput{
		RunID: "run_t" + uniqueSuffix(), PlanRevisionID: p.revisionID,
		HarnessID: "codex", ModelID: "gpt-5", State: "failed", ReasonCode: "ai_review_invalid",
	}
	if err := svc.IngestAIReview(ctx, org, owner, p.planID, fail, fail.RunID+"-failed"); err != nil {
		t.Fatalf("failed ingest = %v", err)
	}
	if got := countRows(t, pool, `SELECT count(*) FROM plan_review_runs WHERE id=$1 AND state='failed' AND reason_code='ai_review_invalid'`, fail.RunID); got != 1 {
		t.Fatalf("failed run rows = %d, want 1", got)
	}
	if got := countRows(t, pool, `SELECT count(*) FROM plan_comments WHERE ai_run_id=$1`, fail.RunID); got != 0 {
		t.Fatalf("a failed run must persist no comments; got %d", got)
	}
	if got := countRows(t, pool, `SELECT count(*) FROM plan_reviews WHERE ai_run_id=$1`, fail.RunID); got != 0 {
		t.Fatalf("a failed run must persist no reviews; got %d", got)
	}
}

func TestListReviewRunsSettlesAbandonedRunsOnly(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	owner := seedUser(t, pool)
	org := seedOrganization(t, pool)
	svc := newTestService(t, pool)
	p := seedConfirmedPlan(t, svc, org, owner)
	repo := NewRepository(pool)

	// Three runs in one batch: one that a dead client left running, one that was
	// admitted but never started, and one that began just now. Only the first two
	// have no other route to a terminal state.
	batchID := seedReviewBatch(t, pool, org, owner, p)
	abandoned := "run_t" + uniqueSuffix()
	stranded := "run_t" + uniqueSuffix()
	fresh := "run_t" + uniqueSuffix()
	if _, err := pool.Exec(ctx, `INSERT INTO plan_review_runs
		(id,plan_id,batch_id,plan_revision_id,harness_id,model_id,reviewer_order,comment_limit,state,created_at)
		VALUES($1,$2,$5,$3,'codex','gpt-5',0,67,'running',now()-interval '20 minutes'),
		      ($6,$2,$5,$3,'claude','opus',1,67,'queued',now()-interval '20 minutes'),
		      ($4,$2,$5,$3,'pi','gpt-5',2,66,'running',now())`,
		abandoned, p.planID, p.revisionID, fresh, batchID, stranded); err != nil {
		t.Fatal(err)
	}

	if _, err := repo.ListReviewRuns(ctx, p.planID); err != nil {
		t.Fatalf("list runs = %v", err)
	}

	for _, runID := range []string{abandoned, stranded} {
		if got := countRows(t, pool, `SELECT count(*) FROM plan_review_runs
			WHERE id=$1 AND state='failed' AND reason_code='review_interrupted' AND completed_at IS NOT NULL`, runID); got != 1 {
			t.Fatalf("run %s should be settled failed with a completion stamp; matching rows = %d", runID, got)
		}
	}
	if got := countRows(t, pool, `SELECT count(*) FROM plan_review_runs WHERE id=$1 AND state='running'`, fresh); got != 1 {
		t.Fatalf("a recently started run must stay running; matching rows = %d", got)
	}
}

// --- batch admission ---------------------------------------------------------

func batchInput(p seededPlan, pairs ...[2]string) AIReviewBatchInput {
	in := AIReviewBatchInput{BatchID: "batch_t" + uniqueSuffix(), PlanRevisionID: p.revisionID}
	for _, pair := range pairs {
		in.Reviewers = append(in.Reviewers, AIReviewBatchReviewer{
			RunID: "run_t" + uniqueSuffix(), HarnessID: pair[0], ModelID: pair[1],
		})
	}
	return in
}

func TestAllocateCommentLimitsSplitsTheBatchCeilingDeterministically(t *testing.T) {
	for n, want := range map[int][]int{1: {200}, 2: {100, 100}, 3: {67, 67, 66}} {
		got := AllocateCommentLimits(n)
		if len(got) != len(want) {
			t.Fatalf("limits for %d reviewers = %v, want %v", n, got, want)
		}
		total := 0
		for i := range got {
			if got[i] != want[i] {
				t.Fatalf("limits for %d reviewers = %v, want %v", n, got, want)
			}
			total += got[i]
		}
		if total != MaxBatchComments {
			t.Fatalf("limits for %d reviewers total %d, want %d", n, total, MaxBatchComments)
		}
	}
	for _, n := range []int{0, -1, 4} {
		if got := AllocateCommentLimits(n); got != nil {
			t.Fatalf("AllocateCommentLimits(%d) = %v, want nil", n, got)
		}
	}
}

func TestDeriveBatchStateWaitsForEveryRunAndTakesTheLastCompletion(t *testing.T) {
	early := time.Date(2026, 8, 31, 10, 0, 0, 0, time.UTC)
	late := early.Add(time.Minute)
	terminal := []PlanReviewRun{
		{State: RunSucceeded, CompletedAt: &early},
		{State: RunStopped, CompletedAt: &late},
		{State: RunFailed, CompletedAt: &early},
	}
	state, at := DeriveBatchState(terminal)
	if state != BatchCompleted || at == nil || !at.Equal(late) {
		t.Fatalf("terminal batch = %s at %v, want completed at %v", state, at, late)
	}
	// One unfinished reviewer keeps the whole batch running, and a batch that is
	// still running has no completion time to show.
	state, at = DeriveBatchState(append(terminal, PlanReviewRun{State: RunQueued}))
	if state != BatchRunning || at != nil {
		t.Fatalf("partial batch = %s at %v, want running with no completion", state, at)
	}
}

func TestStartAIReviewBatchAdmitsEveryReviewerAtomicallyAsQueued(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	owner := seedUser(t, pool)
	org := seedOrganization(t, pool)
	svc := newTestService(t, pool)
	p := seedConfirmedPlan(t, svc, org, owner)

	in := batchInput(p, [2]string{"codex", "gpt-5"}, [2]string{"claude", "opus"}, [2]string{"pi", "gpt-5"})
	if err := svc.StartAIReviewBatch(ctx, org, owner, p.planID, in, in.BatchID); err != nil {
		t.Fatalf("admit = %v", err)
	}

	if got := countRows(t, pool, `SELECT count(*) FROM plan_review_batches
		WHERE id=$1 AND plan_id=$2 AND organization_id=$3 AND plan_digest=$4 AND created_by_user_id=$5`,
		in.BatchID, p.planID, org, p.digest, owner); got != 1 {
		t.Fatalf("batch rows = %d, want 1; the digest must be read from the revision, not the client", got)
	}
	// Every reviewer is durable before any session exists, at its submitted
	// ordinal, with its own share of the ceiling.
	for i, want := range []int{67, 67, 66} {
		if got := countRows(t, pool, `SELECT count(*) FROM plan_review_runs
			WHERE id=$1 AND batch_id=$2 AND state='queued' AND reviewer_order=$3
			  AND comment_limit=$4 AND completed_at IS NULL AND reason_code IS NULL`,
			in.Reviewers[i].RunID, in.BatchID, i, want); got != 1 {
			t.Fatalf("reviewer %d not admitted as queued with limit %d", i, want)
		}
	}

	detail, err := svc.GetPlan(ctx, org, p.planID)
	if err != nil {
		t.Fatal(err)
	}
	if len(detail.ReviewBatches) != 1 {
		t.Fatalf("projected batches = %d, want 1", len(detail.ReviewBatches))
	}
	if detail.ReviewBatches[0].State != BatchRunning || detail.ReviewBatches[0].CompletedAt != nil {
		t.Fatalf("projected batch = %+v, want running with no completion", detail.ReviewBatches[0])
	}
}

func TestStartAIReviewBatchIsIdempotentAndRefusesKeyReuse(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	owner := seedUser(t, pool)
	org := seedOrganization(t, pool)
	svc := newTestService(t, pool)
	p := seedConfirmedPlan(t, svc, org, owner)

	in := batchInput(p, [2]string{"codex", "gpt-5"}, [2]string{"claude", "opus"})
	if err := svc.StartAIReviewBatch(ctx, org, owner, p.planID, in, in.BatchID); err != nil {
		t.Fatal(err)
	}
	// The identical submission is the retry a lost response produces. It must
	// return the same batch, not charge two providers a second time.
	if err := svc.StartAIReviewBatch(ctx, org, owner, p.planID, in, in.BatchID); err != nil {
		t.Fatalf("replay = %v, want nil", err)
	}
	if got := countRows(t, pool, `SELECT count(*) FROM plan_review_runs WHERE batch_id=$1`, in.BatchID); got != 2 {
		t.Fatalf("runs after replay = %d, want exactly 2", got)
	}

	different := in
	different.Reviewers = []AIReviewBatchReviewer{{RunID: "run_t" + uniqueSuffix(), HarnessID: "pi", ModelID: "gpt-5"}}
	if err := svc.StartAIReviewBatch(ctx, org, owner, p.planID, different, in.BatchID); !errors.Is(err, ErrValidation) {
		t.Fatalf("key reuse with new reviewers err = %v, want ErrValidation", err)
	}
}

func TestStartAIReviewBatchRefusesInvalidSubmissions(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	owner := seedUser(t, pool)
	intruder := seedUser(t, pool)
	org := seedOrganization(t, pool)
	svc := newTestService(t, pool)
	p := seedConfirmedPlan(t, svc, org, owner)
	other := seedConfirmedPlan(t, svc, org, owner)

	duplicate := batchInput(p, [2]string{"codex", "gpt-5"}, [2]string{"codex", "gpt-5"})
	four := batchInput(p, [2]string{"a", "m"}, [2]string{"b", "m"}, [2]string{"c", "m"}, [2]string{"d", "m"})
	none := batchInput(p)
	staleRevision := batchInput(p, [2]string{"codex", "gpt-5"})
	staleRevision.PlanRevisionID = other.revisionID
	sharedRunID := batchInput(p, [2]string{"codex", "gpt-5"}, [2]string{"claude", "opus"})
	sharedRunID.Reviewers[1].RunID = sharedRunID.Reviewers[0].RunID

	for name, in := range map[string]AIReviewBatchInput{
		"two identical reviewer pairs":         duplicate,
		"more reviewers than the ceiling":      four,
		"no reviewers at all":                  none,
		"a revision this plan never confirmed": staleRevision,
		"one run id claimed twice":             sharedRunID,
	} {
		if err := svc.StartAIReviewBatch(ctx, org, owner, p.planID, in, in.BatchID); !errors.Is(err, ErrValidation) {
			t.Fatalf("%s: err = %v, want ErrValidation", name, err)
		}
		if got := countRows(t, pool, `SELECT count(*) FROM plan_review_batches WHERE id=$1`, in.BatchID); got != 0 {
			t.Fatalf("%s: batch rows after refusal = %d, want 0", name, got)
		}
	}

	stranger := batchInput(p, [2]string{"codex", "gpt-5"})
	if err := svc.StartAIReviewBatch(ctx, org, intruder, p.planID, stranger, stranger.BatchID); !errors.Is(err, ErrForbidden) {
		t.Fatalf("non-owner admission err = %v, want ErrForbidden", err)
	}
}

func TestMarkAIReviewRunRunningIsACompareAndSet(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	owner := seedUser(t, pool)
	org := seedOrganization(t, pool)
	svc := newTestService(t, pool)
	p := seedConfirmedPlan(t, svc, org, owner)

	in := batchInput(p, [2]string{"codex", "gpt-5"}, [2]string{"claude", "opus"})
	if err := svc.StartAIReviewBatch(ctx, org, owner, p.planID, in, in.BatchID); err != nil {
		t.Fatal(err)
	}
	started, stopped := in.Reviewers[0].RunID, in.Reviewers[1].RunID

	if err := svc.MarkAIReviewRunRunning(ctx, org, owner, p.planID, started); err != nil {
		t.Fatalf("start = %v", err)
	}
	// Starting twice is a retry after a lost response, not a conflict.
	if err := svc.MarkAIReviewRunRunning(ctx, org, owner, p.planID, started); err != nil {
		t.Fatalf("repeat start = %v, want nil", err)
	}

	// A run the person stopped while its session was still being admitted must
	// stay stopped. Otherwise late admission resurrects a cancelled reviewer.
	stop := AIReviewIngestInput{
		RunID: stopped, PlanRevisionID: p.revisionID, HarnessID: "claude", ModelID: "opus",
		State: RunStopped, ReasonCode: "review_stopped",
	}
	if err := svc.IngestAIReview(ctx, org, owner, p.planID, stop, stopped+"-stopped"); err != nil {
		t.Fatalf("stop a queued run = %v", err)
	}
	if err := svc.MarkAIReviewRunRunning(ctx, org, owner, p.planID, stopped); !errors.Is(err, ErrValidation) {
		t.Fatalf("late start of a stopped run err = %v, want ErrValidation", err)
	}
	if got := countRows(t, pool, `SELECT count(*) FROM plan_review_runs WHERE id=$1 AND state='stopped'`, stopped); got != 1 {
		t.Fatalf("stopped run must stay stopped; matching rows = %d", got)
	}
}

func TestBatchCommentCeilingHoldsAcrossThreeReviewers(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	owner := seedUser(t, pool)
	org := seedOrganization(t, pool)
	svc := newTestService(t, pool)
	p := seedConfirmedPlan(t, svc, org, owner)

	in := batchInput(p, [2]string{"codex", "gpt-5"}, [2]string{"claude", "opus"}, [2]string{"pi", "gpt-5"})
	if err := svc.StartAIReviewBatch(ctx, org, owner, p.planID, in, in.BatchID); err != nil {
		t.Fatal(err)
	}

	settle := func(reviewer AIReviewBatchReviewer, count int) error {
		ingest := AIReviewIngestInput{
			RunID: reviewer.RunID, PlanRevisionID: p.revisionID, HarnessID: reviewer.HarnessID,
			ModelID: reviewer.ModelID, State: RunSucceeded, Verdict: "changes_requested",
		}
		for i := 0; i < count; i++ {
			ingest.Comments = append(ingest.Comments, AIReviewCommentInput{
				ID: "c" + strconv.Itoa(i), AnchorSection: "S", AnchorSelection: "x",
				Severity: "low", Body: "finding",
			})
		}
		return svc.IngestAIReview(ctx, org, owner, p.planID, ingest,
			reviewer.RunID+"-succeeded-"+strconv.Itoa(count))
	}

	// One reviewer cannot spend the batch's whole budget: its allotment is 67.
	if err := settle(in.Reviewers[0], 68); !errors.Is(err, ErrValidation) {
		t.Fatalf("over-allotment ingest err = %v, want ErrValidation", err)
	}
	if got := countRows(t, pool, `SELECT count(*) FROM plan_comments WHERE ai_run_id=$1`, in.Reviewers[0].RunID); got != 0 {
		t.Fatalf("a refused ingest must persist nothing; comment rows = %d", got)
	}

	for i, count := range []int{67, 67, 66} {
		if err := settle(in.Reviewers[i], count); err != nil {
			t.Fatalf("reviewer %d settling %d comments = %v", i, count, err)
		}
	}
	if got := countRows(t, pool, `SELECT count(*) FROM plan_comments c
		JOIN plan_review_runs r ON r.id = c.ai_run_id WHERE r.batch_id=$1`, in.BatchID); got != MaxBatchComments {
		t.Fatalf("batch comment total = %d, want exactly %d", got, MaxBatchComments)
	}

	detail, err := svc.GetPlan(ctx, org, p.planID)
	if err != nil {
		t.Fatal(err)
	}
	if detail.ReviewBatches[0].State != BatchCompleted || detail.ReviewBatches[0].CompletedAt == nil {
		t.Fatalf("fully settled batch = %+v, want completed with a time", detail.ReviewBatches[0])
	}
}

func TestSingleRunStartStillWorksForClientsWithoutBatches(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	owner := seedUser(t, pool)
	org := seedOrganization(t, pool)
	svc := newTestService(t, pool)
	p := seedConfirmedPlan(t, svc, org, owner)

	// The pre-batch desktop starts a run directly. It must keep working for the
	// one release where both clients exist, and the run it starts must still end
	// up inside a batch so the schema invariant is never weakened for it.
	runID := "run_t" + uniqueSuffix()
	start := AIReviewIngestInput{
		RunID: runID, PlanRevisionID: p.revisionID, HarnessID: "codex", ModelID: "gpt-5", State: RunRunning,
	}
	if err := svc.IngestAIReview(ctx, org, owner, p.planID, start, runID+"-running"); err != nil {
		t.Fatalf("legacy start = %v", err)
	}
	if got := countRows(t, pool, `SELECT count(*) FROM plan_review_runs r
		JOIN plan_review_batches b ON b.id = r.batch_id
		WHERE r.id=$1 AND r.reviewer_order=0 AND r.comment_limit=200 AND b.plan_id=$2`,
		runID, p.planID); got != 1 {
		t.Fatalf("legacy run should sit in a one-run batch with the full allotment; matching rows = %d", got)
	}
}

func TestIngestAIReviewRequiresPlanOwner(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	owner := seedUser(t, pool)
	intruder := seedUser(t, pool)
	org := seedOrganization(t, pool)
	svc := newTestService(t, pool)
	p := seedConfirmedPlan(t, svc, org, owner)

	in := succeededReview(p, "approved")
	err := svc.IngestAIReview(ctx, org, intruder, p.planID, in, in.RunID+"-succeeded")
	if !errors.Is(err, ErrForbidden) {
		t.Fatalf("non-owner ingest err = %v, want ErrForbidden", err)
	}
	if got := countRows(t, pool, `SELECT count(*) FROM plan_review_runs WHERE id=$1`, in.RunID); got != 0 {
		t.Fatalf("run rows after forbidden ingest = %d, want 0", got)
	}
}
