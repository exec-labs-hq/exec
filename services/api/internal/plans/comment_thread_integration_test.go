package plans

import (
	"context"
	"errors"
	"strings"
	"testing"
)

// rootComment records one anchored comment and returns its id.
func rootComment(t *testing.T, svc *Service, orgID, actorID string, p seededPlan, body string) string {
	t.Helper()
	id := "comment_t" + uniqueSuffix()
	if err := svc.AddHumanComment(context.Background(), orgID, actorID, p.planID, PlanComment{
		ID: id, PlanRevisionID: p.revisionID, AnchorSection: "Summary",
		AnchorSelection: "auto RPA", Body: body,
	}, key("comment")); err != nil {
		t.Fatalf("root comment: %v", err)
	}
	return id
}

func reply(svc *Service, orgID, actorID string, p seededPlan, parentID, body string) error {
	parent := parentID
	return svc.AddHumanComment(context.Background(), orgID, actorID, p.planID, PlanComment{
		ID: "comment_t" + uniqueSuffix(), PlanRevisionID: p.revisionID,
		ParentCommentID: &parent, Body: body,
	}, key("reply"))
}

func TestAnyOrganizationMemberMayCommentAndReply(t *testing.T) {
	pool := testPool(t)
	owner := seedUser(t, pool)
	teammate := seedUser(t, pool)
	org := seedOrganization(t, pool)
	svc := newTestService(t, pool, teammate)
	p := seedConfirmedPlan(t, svc, org, owner)

	// Retiring reviewer administration means a teammate can raise a question
	// without the owner first granting them a role.
	root := rootComment(t, svc, org, teammate, p, "Should this be the scoped name?")
	if err := reply(svc, org, owner, p, root, "Yes, scoped."); err != nil {
		t.Fatalf("owner reply: %v", err)
	}
	if err := reply(svc, org, teammate, p, root, "Then this is fine."); err != nil {
		t.Fatalf("teammate reply: %v", err)
	}

	detail, err := svc.GetPlan(context.Background(), org, p.planID)
	if err != nil {
		t.Fatal(err)
	}
	if len(detail.Comments) != 3 {
		t.Fatalf("comments = %d, want 3", len(detail.Comments))
	}
	// Oldest first, so a client assembles threads in one pass without sorting.
	if detail.Comments[0].ID != root || detail.Comments[0].ParentCommentID != nil {
		t.Fatalf("first comment = %+v, want the unparented root", detail.Comments[0])
	}
	for _, comment := range detail.Comments[1:] {
		if comment.ParentCommentID == nil || *comment.ParentCommentID != root {
			t.Fatalf("reply parent = %v, want %q", comment.ParentCommentID, root)
		}
		if comment.AnchorSection != "" || comment.AnchorSelection != "" {
			t.Fatalf("reply carries an anchor: %+v", comment)
		}
	}
}

func TestAReplyCannotBeRepliedTo(t *testing.T) {
	pool := testPool(t)
	owner := seedUser(t, pool)
	org := seedOrganization(t, pool)
	svc := newTestService(t, pool)
	p := seedConfirmedPlan(t, svc, org, owner)

	root := rootComment(t, svc, org, owner, p, "Needs a rollback step.")
	if err := reply(svc, org, owner, p, root, "Added under Verification."); err != nil {
		t.Fatal(err)
	}
	detail, err := svc.GetPlan(context.Background(), org, p.planID)
	if err != nil {
		t.Fatal(err)
	}
	var replyID string
	for _, comment := range detail.Comments {
		if comment.ParentCommentID != nil {
			replyID = comment.ID
		}
	}

	// Depth is one by construction. A second level would make the rendered
	// thread, and notes.md with it, a tree nobody agreed to read.
	if err := reply(svc, org, owner, p, replyID, "And another thing."); !errors.Is(err, ErrValidation) {
		t.Fatalf("nested reply err = %v, want ErrValidation", err)
	}
	if got := countRows(t, pool, `SELECT count(*) FROM plan_comments WHERE plan_id=$1`, p.planID); got != 2 {
		t.Fatalf("comment rows = %d, want 2", got)
	}
}

func TestReplyToAnotherPlansCommentIsRejected(t *testing.T) {
	pool := testPool(t)
	owner := seedUser(t, pool)
	org := seedOrganization(t, pool)
	svc := newTestService(t, pool)
	target := seedConfirmedPlan(t, svc, org, owner)
	other := seedConfirmedPlan(t, svc, org, owner)

	foreign := rootComment(t, svc, org, owner, other, "Unrelated question.")
	if err := reply(svc, org, owner, target, foreign, "Attaching where it does not belong."); !errors.Is(err, ErrValidation) {
		t.Fatalf("cross-plan reply err = %v, want ErrValidation", err)
	}
	if got := countRows(t, pool, `SELECT count(*) FROM plan_comments WHERE plan_id=$1`, target.planID); got != 0 {
		t.Fatalf("comment rows on the target plan = %d, want 0", got)
	}
}

func TestResolveAndReopenRecordWhoDecided(t *testing.T) {
	pool := testPool(t)
	owner := seedUser(t, pool)
	teammate := seedUser(t, pool)
	org := seedOrganization(t, pool)
	svc := newTestService(t, pool, teammate)
	p := seedConfirmedPlan(t, svc, org, owner)
	ctx := context.Background()

	root := rootComment(t, svc, org, owner, p, "Should this be the scoped name?")
	// Anyone on the team may close a thread, including someone who did not open
	// it: the person who can answer is not always the person who asked.
	if err := svc.SetCommentState(ctx, org, teammate, p.planID, root, CommentResolved, key("resolve")); err != nil {
		t.Fatalf("resolve: %v", err)
	}

	detail, err := svc.GetPlan(ctx, org, p.planID)
	if err != nil {
		t.Fatal(err)
	}
	resolved := detail.Comments[0]
	if resolved.State != CommentResolved || resolved.ResolvedAt == nil ||
		resolved.ResolvedByUserID == nil || *resolved.ResolvedByUserID != teammate {
		t.Fatalf("resolved comment = %+v, want resolved by %q with a timestamp", resolved, teammate)
	}

	if err := svc.SetCommentState(ctx, org, owner, p.planID, root, CommentOpen, key("reopen")); err != nil {
		t.Fatalf("reopen: %v", err)
	}
	detail, err = svc.GetPlan(ctx, org, p.planID)
	if err != nil {
		t.Fatal(err)
	}
	reopened := detail.Comments[0]
	if reopened.State != CommentOpen || reopened.ResolvedAt != nil || reopened.ResolvedByUserID != nil {
		t.Fatalf("reopened comment = %+v, want open with no resolution stamp", reopened)
	}
}

func TestResolvingSomethingThatIsNotARootThreadFails(t *testing.T) {
	pool := testPool(t)
	owner := seedUser(t, pool)
	org := seedOrganization(t, pool)
	svc := newTestService(t, pool)
	p := seedConfirmedPlan(t, svc, org, owner)
	ctx := context.Background()

	root := rootComment(t, svc, org, owner, p, "Needs a rollback step.")
	if err := reply(svc, org, owner, p, root, "Added under Verification."); err != nil {
		t.Fatal(err)
	}
	detail, err := svc.GetPlan(ctx, org, p.planID)
	if err != nil {
		t.Fatal(err)
	}
	var replyID string
	for _, comment := range detail.Comments {
		if comment.ParentCommentID != nil {
			replyID = comment.ID
		}
	}

	// A reply has no state of its own. Resolving one must fail loudly rather
	// than report success for a change it did not make.
	if err := svc.SetCommentState(ctx, org, owner, p.planID, replyID, CommentResolved, key("reply-state")); !errors.Is(err, ErrCommentNotFound) {
		t.Fatalf("resolving a reply err = %v, want ErrCommentNotFound", err)
	}
	if err := svc.SetCommentState(ctx, org, owner, p.planID, "comment_missing", CommentResolved, key("missing")); !errors.Is(err, ErrCommentNotFound) {
		t.Fatalf("resolving an unknown comment err = %v, want ErrCommentNotFound", err)
	}
	if err := svc.SetCommentState(ctx, org, owner, p.planID, root, "archived", key("bad-state")); !errors.Is(err, ErrValidation) {
		t.Fatalf("unknown state err = %v, want ErrValidation", err)
	}
}

func TestCommentBodyAndSelectionAreUncapped(t *testing.T) {
	pool := testPool(t)
	owner := seedUser(t, pool)
	org := seedOrganization(t, pool)
	svc := newTestService(t, pool)
	p := seedConfirmedPlan(t, svc, org, owner)

	// The old domain refused a body over 4096 bytes and a selection over 2048.
	// A review note is worth as many words as the reviewer needs.
	body := strings.Repeat("Reviewers write long notes. ", 4000)
	selection := strings.Repeat("quoted plan text ", 400)
	id := "comment_t" + uniqueSuffix()
	if err := svc.AddHumanComment(context.Background(), org, owner, p.planID, PlanComment{
		ID: id, PlanRevisionID: p.revisionID, AnchorSection: "Summary",
		AnchorSelection: selection, Body: body,
	}, key("long")); err != nil {
		t.Fatalf("long comment: %v", err)
	}
	detail, err := svc.GetPlan(context.Background(), org, p.planID)
	if err != nil {
		t.Fatal(err)
	}
	if got := detail.Comments[0].Body; got != body {
		t.Fatalf("stored body length = %d, want %d", len(got), len(body))
	}
	if got := detail.Comments[0].AnchorSelection; got != selection {
		t.Fatalf("stored selection length = %d, want %d", len(got), len(selection))
	}
}

func TestEveryCommentIsReturnedWithoutTruncation(t *testing.T) {
	pool := testPool(t)
	owner := seedUser(t, pool)
	org := seedOrganization(t, pool)
	svc := newTestService(t, pool)
	p := seedConfirmedPlan(t, svc, org, owner)

	// The read model previously capped comments at 500 rows. notes.md promises
	// to hold everything the plan holds, so a silent cut is a broken promise.
	// Seeded directly: the point is the read path, not 600 round trips.
	for i := 0; i < 600; i++ {
		if _, err := pool.Exec(context.Background(),
			`INSERT INTO plan_comments(id,plan_id,plan_revision_id,section_id,selected_text,body,
			 author_user_id,state,source,author_ref,anchor_section,anchor_selection)
			 VALUES($1,$2,$3,'Summary','',$4,$5,'open','human',$5,'Summary','')`,
			"comment_bulk"+uniqueSuffix(), p.planID, p.revisionID, "note", owner); err != nil {
			t.Fatal(err)
		}
	}
	detail, err := svc.GetPlan(context.Background(), org, p.planID)
	if err != nil {
		t.Fatal(err)
	}
	if len(detail.Comments) != 600 {
		t.Fatalf("comments = %d, want 600", len(detail.Comments))
	}
}

func TestAReplyCannotAttachToAnAIFinding(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	owner := seedUser(t, pool)
	org := seedOrganization(t, pool)
	svc := newTestService(t, pool)
	p := seedConfirmedPlan(t, svc, org, owner)

	in := succeededReview(p, "changes_requested", AIReviewCommentInput{
		ID: "c1", AnchorSection: "Reliability", AnchorSelection: "retry forever",
		Severity: "high", Body: "Bound the retry budget.",
	})
	if err := svc.IngestAIReview(ctx, org, owner, p.planID, in, in.RunID+"-succeeded"); err != nil {
		t.Fatal(err)
	}
	var aiCommentID string
	if err := pool.QueryRow(ctx,
		`SELECT id FROM plan_comments WHERE plan_id=$1 AND source='ai'`, p.planID).Scan(&aiCommentID); err != nil {
		t.Fatal(err)
	}

	// An AI finding is not a conversation. The rail and notes.md read human
	// threads only, so a reply attached to a finding would be written and then
	// be invisible everywhere - the worst of both outcomes.
	if err := reply(svc, org, owner, p, aiCommentID, "Replying to a machine."); !errors.Is(err, ErrValidation) {
		t.Fatalf("reply to an AI comment err = %v, want ErrValidation", err)
	}
	if got := countRows(t, pool, `SELECT count(*) FROM plan_comments WHERE plan_id=$1 AND source='human'`, p.planID); got != 0 {
		t.Fatalf("human comment rows = %d, want 0", got)
	}

	// The database owns this invariant, so it must hold against direct SQL too.
	_, err := pool.Exec(ctx, `INSERT INTO plan_comments(id,plan_id,plan_revision_id,parent_comment_id,
		section_id,selected_text,body,author_user_id,state,source,author_ref,anchor_section,anchor_selection)
		VALUES($1,$2,$3,$4,'','','direct',$5,'open','human',$5,'','')`,
		"comment_direct"+uniqueSuffix(), p.planID, p.revisionID, aiCommentID, owner)
	if err == nil {
		t.Fatal("direct SQL attached a reply to an AI finding")
	}
}

func TestAReplyCannotCarryResolutionState(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	owner := seedUser(t, pool)
	org := seedOrganization(t, pool)
	svc := newTestService(t, pool)
	p := seedConfirmedPlan(t, svc, org, owner)

	root := rootComment(t, svc, org, owner, p, "Should this be the scoped name?")
	if err := reply(svc, org, owner, p, root, "Yes, scoped."); err != nil {
		t.Fatal(err)
	}
	var replyID string
	if err := pool.QueryRow(ctx,
		`SELECT id FROM plan_comments WHERE plan_id=$1 AND parent_comment_id IS NOT NULL`, p.planID).Scan(&replyID); err != nil {
		t.Fatal(err)
	}

	// Resolving belongs to the thread, not to one line of it. The API refuses,
	// and so must the table, because the table is where the invariant lives.
	if _, err := pool.Exec(ctx,
		`UPDATE plan_comments SET state='resolved', resolved_at=now(), resolved_by_user_id=$2 WHERE id=$1`,
		replyID, owner); err == nil {
		t.Fatal("direct SQL resolved a reply")
	}
	// A resolver without a resolution is equally impossible, on a root or a reply.
	if _, err := pool.Exec(ctx,
		`UPDATE plan_comments SET resolved_by_user_id=$2 WHERE id=$1`, root, owner); err == nil {
		t.Fatal("direct SQL named a resolver for an open thread")
	}
}
