package migrations_test

// Migration reversibility, proven against a real database.
//
// A rollback is run during an incident, by someone who is already having a bad
// day. It must not be the thing that destroys a colleague's review comments, so
// this test asserts the property the migration claims: up, then down, then up
// again returns every row and every byte.
//
// It needs a database it may migrate down, which no other suite can share, so
// it runs only when EXEC_TEST_MIGRATION_DATABASE_URL points at a disposable one:
//
//	createdb exec_migration_test
//	EXEC_TEST_MIGRATION_DATABASE_URL=postgres://.../exec_migration_test go test ./migrations/...
//
// Locally that variable may be absent and the test skips. In CI it may not: a
// gate that skips is a gate that passes, and this one exists to catch a
// rollback that destroys review comments.

import (
	"context"
	"database/sql"
	"os"
	"strings"
	"testing"

	"github.com/exec/api/migrations"
	_ "github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"
)

func migrationDB(t *testing.T) *sql.DB {
	t.Helper()
	url := os.Getenv("EXEC_TEST_MIGRATION_DATABASE_URL")
	if url == "" {
		if os.Getenv("CI") != "" {
			t.Fatal("EXEC_TEST_MIGRATION_DATABASE_URL is required in CI: migration reversibility must never be skipped")
		}
		t.Skip("EXEC_TEST_MIGRATION_DATABASE_URL is not set")
	}
	db, err := sql.Open("pgx", url)
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Ping(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	goose.SetBaseFS(migrations.Files)
	if err := goose.SetDialect("postgres"); err != nil {
		t.Fatal(err)
	}
	return db
}

func migrate(t *testing.T, db *sql.DB, command string) {
	t.Helper()
	if err := goose.RunContext(context.Background(), command, db, "."); err != nil {
		t.Fatalf("goose %s: %v", command, err)
	}
}

func exec(t *testing.T, db *sql.DB, query string, args ...any) {
	t.Helper()
	if _, err := db.Exec(query, args...); err != nil {
		t.Fatalf("%s: %v", strings.SplitN(query, "\n", 2)[0], err)
	}
}

// seedThread writes a plan with one resolved root, one open root carrying a body
// and a selection far past the pre-migration limits, and one reply.
func seedThread(t *testing.T, db *sql.DB) (longBody, longSelection string) {
	t.Helper()
	longBody = strings.Repeat("Reviewers write long comments. ", 400)
	longSelection = strings.Repeat("quoted plan text ", 200)

	exec(t, db, `INSERT INTO users(id,email,email_verified,display_name,given_name)
		VALUES('user_rt','rt@acme.test',true,'Round Trip','Round') ON CONFLICT (id) DO NOTHING`)
	exec(t, db, `INSERT INTO organizations(id,name,slug,created_by_user_id)
		VALUES('org_rt','Round Trip','round-trip','user_rt') ON CONFLICT (id) DO NOTHING`)
	exec(t, db, `INSERT INTO cloud_repositories(id,organization_id,canonical_remote,origin,display_name)
		VALUES('repo_rt','org_rt','github.com/acme/rt','remote','rt') ON CONFLICT (id) DO NOTHING`)
	exec(t, db, `INSERT INTO plans(id,organization_id,cloud_repository_id,owner_user_id,title,slug,status,branch)
		VALUES('plan_rt','org_rt','repo_rt','user_rt','Round trip','round-trip','planning','main')
		ON CONFLICT (id) DO NOTHING`)
	exec(t, db, `INSERT INTO plan_revisions(id,plan_id,seq,aggregate_digest,actor_user_id)
		VALUES('rev_rt','plan_rt',1,'digest','user_rt') ON CONFLICT (id) DO NOTHING`)

	root := `INSERT INTO plan_comments(id,plan_id,plan_revision_id,section_id,selected_text,body,
		author_user_id,state,source,author_ref,anchor_section,anchor_selection%s)
		VALUES($1,'plan_rt','rev_rt','Summary',$2,$3,'user_rt',$4,'human','user_rt','Summary',$2%s)`
	exec(t, db, sprintf(root, ",resolved_by_user_id,resolved_at", ",'user_rt','2026-08-30T10:00:00Z'"),
		"comment_rt_resolved", "quoted", "A resolved thread.", "resolved")
	exec(t, db, sprintf(root, "", ""), "comment_rt_long", longSelection, longBody, "open")
	exec(t, db, `INSERT INTO plan_comments(id,plan_id,plan_revision_id,parent_comment_id,section_id,
		selected_text,body,author_user_id,state,source,author_ref,anchor_section,anchor_selection)
		VALUES('comment_rt_reply','plan_rt','rev_rt','comment_rt_long','','',$1,'user_rt','open','human','user_rt','','')`,
		"A reply that must survive a rollback.")
	return longBody, longSelection
}

func sprintf(format string, args ...any) string {
	out := format
	for _, arg := range args {
		out = strings.Replace(out, "%s", arg.(string), 1)
	}
	return out
}

// seedReviewBatch writes one three-reviewer batch whose runs sit in states the
// pre-batch schema cannot spell: one queued, one stopped, one succeeded.
func seedReviewBatch(t *testing.T, db *sql.DB) {
	t.Helper()
	exec(t, db, `INSERT INTO plan_review_batches
		(id,organization_id,plan_id,plan_revision_id,plan_digest,created_by_user_id,created_at)
		VALUES('batch_rt','org_rt','plan_rt','rev_rt','digest','user_rt','2026-08-31T09:00:00Z')`)
	exec(t, db, `INSERT INTO plan_review_runs
		(id,plan_id,batch_id,plan_revision_id,harness_id,model_id,reviewer_order,comment_limit,state,reason_code,completed_at)
		VALUES('run_rt_a','plan_rt','batch_rt','rev_rt','codex','gpt-5',0,67,'succeeded',NULL,'2026-08-31T09:05:00Z'),
		      ('run_rt_b','plan_rt','batch_rt','rev_rt','claude','opus',1,67,'stopped','review_stopped','2026-08-31T09:06:00Z'),
		      ('run_rt_c','plan_rt','batch_rt','rev_rt','pi','gpt-5',2,66,'queued',NULL,NULL)`)
}

// A rollback must not turn a three-reviewer submission into three unrelated
// runs, and re-running the Up must restore membership, ordinals, allotments,
// and the two states the old vocabulary had no word for.
func TestRollbackAndReRunPreserveReviewBatchMembership(t *testing.T) {
	db := migrationDB(t)
	migrate(t, db, "up")
	t.Cleanup(func() {
		migrate(t, db, "up")
		exec(t, db, `DELETE FROM plan_review_batch_archive WHERE plan_id='plan_rt'`)
		exec(t, db, `DELETE FROM plan_comment_thread_archive WHERE plan_id='plan_rt'`)
		exec(t, db, `DELETE FROM plans WHERE id='plan_rt'`)
		exec(t, db, `DELETE FROM cloud_repositories WHERE id='repo_rt'`)
		exec(t, db, `DELETE FROM organizations WHERE id='org_rt'`)
		exec(t, db, `DELETE FROM users WHERE id='user_rt'`)
	})

	seedThread(t, db)
	seedReviewBatch(t, db)

	migrate(t, db, "down")
	migrate(t, db, "up")

	for _, want := range []struct {
		id     string
		order  int
		limit  int
		state  string
		reason string
	}{
		{"run_rt_a", 0, 67, "succeeded", ""},
		{"run_rt_b", 1, 67, "stopped", "review_stopped"},
		{"run_rt_c", 2, 66, "queued", ""},
	} {
		var batch, state, reason string
		var order, limit int
		if err := db.QueryRow(`SELECT batch_id, reviewer_order, comment_limit, state,
			COALESCE(reason_code,'') FROM plan_review_runs WHERE id=$1`, want.id).
			Scan(&batch, &order, &limit, &state, &reason); err != nil {
			t.Fatalf("%s did not survive the rollback: %v", want.id, err)
		}
		if batch != "batch_rt" || order != want.order || limit != want.limit ||
			state != want.state || reason != want.reason {
			t.Fatalf("%s restored as batch=%q order=%d limit=%d state=%q reason=%q",
				want.id, batch, order, limit, state, reason)
		}
	}

	var digest, author string
	var createdAt sql.NullTime
	if err := db.QueryRow(`SELECT plan_digest, created_by_user_id, created_at
		FROM plan_review_batches WHERE id='batch_rt'`).Scan(&digest, &author, &createdAt); err != nil {
		t.Fatalf("the batch did not survive the rollback: %v", err)
	}
	if digest != "digest" || author != "user_rt" || !createdAt.Valid {
		t.Fatalf("batch restored as digest=%q author=%q at=%v", digest, author, createdAt)
	}
	if got := createdAt.Time.UTC().Format("2006-01-02T15:04:05Z"); got != "2026-08-31T09:00:00Z" {
		t.Fatalf("batch created_at restored as %s; the original stamp must survive, not the migration's clock", got)
	}

	var archived int
	if err := db.QueryRow(`SELECT count(*) FROM plan_review_batch_archive WHERE plan_id='plan_rt'`).
		Scan(&archived); err != nil {
		t.Fatal(err)
	}
	if archived != 0 {
		t.Fatalf("archive still holds %d row(s) after a successful restore", archived)
	}
}

func TestRollbackAndReRunPreserveEveryComment(t *testing.T) {
	db := migrationDB(t)
	migrate(t, db, "up")
	t.Cleanup(func() {
		migrate(t, db, "up")
		exec(t, db, `DELETE FROM plan_review_batch_archive WHERE plan_id='plan_rt'`)
		exec(t, db, `DELETE FROM plan_comment_thread_archive WHERE plan_id='plan_rt'`)
		exec(t, db, `DELETE FROM plans WHERE id='plan_rt'`)
		exec(t, db, `DELETE FROM cloud_repositories WHERE id='repo_rt'`)
		exec(t, db, `DELETE FROM organizations WHERE id='org_rt'`)
		exec(t, db, `DELETE FROM users WHERE id='user_rt'`)
	})

	longBody, longSelection := seedThread(t, db)

	migrate(t, db, "down")
	migrate(t, db, "up")

	var body, selection string
	if err := db.QueryRow(`SELECT body, anchor_selection FROM plan_comments WHERE id='comment_rt_long'`).
		Scan(&body, &selection); err != nil {
		t.Fatal(err)
	}
	if body != longBody {
		t.Fatalf("body survived as %d bytes, want %d", len(body), len(longBody))
	}
	if selection != longSelection {
		t.Fatalf("selection survived as %d bytes, want %d", len(selection), len(longSelection))
	}

	var parent, replyBody string
	if err := db.QueryRow(`SELECT parent_comment_id, body FROM plan_comments WHERE id='comment_rt_reply'`).
		Scan(&parent, &replyBody); err != nil {
		t.Fatalf("the reply did not survive the rollback: %v", err)
	}
	if parent != "comment_rt_long" || replyBody != "A reply that must survive a rollback." {
		t.Fatalf("reply restored as parent=%q body=%q", parent, replyBody)
	}

	var state, resolver string
	var resolvedAt sql.NullTime
	if err := db.QueryRow(`SELECT state, COALESCE(resolved_by_user_id,''), resolved_at
		FROM plan_comments WHERE id='comment_rt_resolved'`).Scan(&state, &resolver, &resolvedAt); err != nil {
		t.Fatal(err)
	}
	if state != "resolved" || resolver != "user_rt" || !resolvedAt.Valid {
		t.Fatalf("resolution restored as state=%q resolver=%q at=%v", state, resolver, resolvedAt)
	}
	if got := resolvedAt.Time.UTC().Format("2006-01-02T15:04:05Z"); got != "2026-08-30T10:00:00Z" {
		t.Fatalf("resolved_at restored as %s; the original stamp must survive, not the migration's clock", got)
	}

	var archived int
	if err := db.QueryRow(`SELECT count(*) FROM plan_comment_thread_archive WHERE plan_id='plan_rt'`).
		Scan(&archived); err != nil {
		t.Fatal(err)
	}
	if archived != 0 {
		t.Fatalf("archive still holds %d row(s) after a successful restore", archived)
	}
}
