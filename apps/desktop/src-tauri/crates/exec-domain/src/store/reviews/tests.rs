use super::super::Store;

use super::*;

fn store_with_user() -> (Store, String) {
    let store = Store::open_in_memory().expect("in-memory store");
    let user = crate::store::PublicUser {
        id: "user_review".into(),
        email: "review@acme.test".into(),
        email_verified: true,
        display_name: "Review".into(),
        given_name: "Review".into(),
        family_name: String::new(),
        avatar_url: String::new(),
    };
    store.upsert_user(&user).expect("seed user");
    (store, "user_review".to_string())
}

fn claim(store: &Store, user: &str, operation: &str, hash: &str) -> AdmissionClaim {
    store
        .claim_review_admission(
            operation,
            "batch_1",
            user,
            ReviewScope::Plan,
            "plan_1",
            hash,
        )
        .expect("claim")
}

#[test]
fn an_admission_is_claimed_once_and_replayed_thereafter() {
    let (store, user) = store_with_user();

    assert_eq!(
        claim(&store, &user, "op_1", "hash"),
        AdmissionClaim::Claimed
    );
    // The identical resubmission a lost response produces must observe the
    // existing operation, never start a second one.
    assert_eq!(
        claim(&store, &user, "op_1", "hash"),
        AdmissionClaim::Replay(AdmissionPhase::Requested)
    );
    // The same operation id carrying different content is a caller bug, and
    // silently replaying the first request would answer a question nobody
    // asked.
    assert_eq!(
        claim(&store, &user, "op_1", "other-hash"),
        AdmissionClaim::Conflict
    );
}

#[test]
fn an_admission_answers_exactly_once() {
    let (store, user) = store_with_user();
    claim(&store, &user, "op_1", "hash");
    store
        .mark_review_admission_preparing("op_1")
        .expect("preparing");

    assert!(store
        .settle_review_admission("op_1", true, None)
        .expect("admit"));
    // A later refusal - a timeout racing a success, or reconciliation
    // arriving after the fact - must not rewrite the answer.
    assert!(!store
        .settle_review_admission("op_1", false, Some("review_interrupted"))
        .expect("late refusal"));

    let record = store
        .review_admission("op_1", &user)
        .expect("read")
        .expect("row");
    assert_eq!(record.phase, AdmissionPhase::Admitted);
    assert_eq!(record.reason_code, None);
    assert!(record.phase.is_terminal());
    assert!(store
        .unsettled_review_admissions(&user)
        .expect("unsettled")
        .is_empty());
}

#[test]
fn an_unanswered_admission_survives_for_reconciliation() {
    let (store, user) = store_with_user();
    claim(&store, &user, "op_live", "hash");
    store
        .claim_review_admission(
            "op_done",
            "batch_2",
            &user,
            ReviewScope::Workspace,
            "thread_1",
            "hash2",
        )
        .expect("claim");
    store
        .settle_review_admission("op_done", true, None)
        .expect("admit");

    let pending = store.unsettled_review_admissions(&user).expect("unsettled");
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].operation_id, "op_live");
    assert_eq!(pending[0].scope, ReviewScope::Plan);
}

#[test]
fn only_runs_from_an_earlier_process_epoch_are_stale() {
    let (store, user) = store_with_user();
    let mut record = RunRecord {
        run_id: "run_old".into(),
        batch_id: "batch_1".into(),
        user_id: user.clone(),
        scope: ReviewScope::Plan,
        scope_id: "plan_1".into(),
        reviewer_order: 0,
        output_path_relative: "run_old.json".into(),
        process_epoch: "epoch-1".into(),
        remote_admission_started: true,
        domain_admitted: true,
        stop_requested: false,
        settlement: None,
    };
    store.record_review_run(&record).expect("old run");
    record.run_id = "run_current".into();
    record.reviewer_order = 1;
    record.process_epoch = "epoch-2".into();
    store.record_review_run(&record).expect("current run");

    let stale = store.stale_review_runs(&user, "epoch-2").expect("stale");
    assert_eq!(stale.len(), 1);
    assert_eq!(stale[0].run_id, "run_old");

    // A settled run is forgotten only after delivery and cleanup, so
    // forgetting it is what proves both finished.
    store.forget_review_run("run_old").expect("forget");
    assert!(store
        .stale_review_runs(&user, "epoch-2")
        .expect("stale")
        .is_empty());
}

// --- workspace review results --------------------------------------------

/// A user, a repository, and one worktree thread: the minimum a workspace
/// review needs to exist against.
fn store_with_worktree() -> (Store, String, String) {
    let (store, user) = store_with_user();
    let connection = store.connection.lock().unwrap();
    connection
            .execute_batch(
                "INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at) \
                   VALUES('repo_1','user_review','Exec','local','/tmp/exec','main',1,1); \
                 INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path) \
                   VALUES('thread_1','repo_1','user_review','Task',1,1,1,'task','/tmp/exec-wt');",
            )
            .unwrap();
    drop(connection);
    (store, user, "thread_1".to_string())
}

fn admission(
    batch_id: &str,
    user: &str,
    reviewers: &[(&str, &str, &str, i64)],
) -> WorkspaceReviewAdmission {
    WorkspaceReviewAdmission {
        batch_id: batch_id.into(),
        user_id: user.into(),
        thread_id: "thread_1".into(),
        repository_id: "repo_1".into(),
        base_commit: "base000".into(),
        head_commit: "head000".into(),
        tree_oid: format!("tree-{batch_id}"),
        changed_file_count: 3,
        reviewers: reviewers
            .iter()
            .map(|(run, harness, model, limit)| {
                ((*run).into(), (*harness).into(), (*model).into(), *limit)
            })
            .collect(),
    }
}

fn comment(id: &str, path: Option<&str>) -> WorkspaceReviewCommentInput {
    WorkspaceReviewCommentInput {
        id: id.into(),
        path: path.map(str::to_string),
        start_line: path.map(|_| 42),
        end_line: path.map(|_| 46),
        severity: "high".into(),
        title: "Refresh token can be reused".into(),
        body: "Invalidate the refresh token on logout.".into(),
    }
}

#[test]
fn workspace_admission_commits_domain_rows_and_recovery_rows_together() {
    let (store, user, thread) = store_with_worktree();
    let admission = admission("batch_atomic", &user, &[("run_a", "codex", "gpt-5", 200)]);
    assert_eq!(
        store
            .claim_review_admission(
                "op_atomic",
                &admission.batch_id,
                &user,
                ReviewScope::Workspace,
                &thread,
                "request-hash",
            )
            .expect("claim"),
        AdmissionClaim::Claimed
    );

    assert!(store
        .admit_workspace_review_with_journal("op_atomic", "epoch-1", &admission)
        .expect("atomic admission"));
    assert_eq!(
        store
            .review_admission("op_atomic", &user)
            .expect("admission")
            .expect("row")
            .phase,
        AdmissionPhase::Admitted
    );
    let runs = store.journaled_runs_for_user(&user).expect("journal");
    assert_eq!(runs.len(), 1);
    assert!(runs[0].domain_admitted);
    assert!(runs[0].remote_admission_started);
    assert_eq!(
        store
            .workspace_review_batches(&user, &thread)
            .expect("batches")[0]
            .runs
            .len(),
        1,
        "the operation, domain run, and recovery journal commit as one unit"
    );
}

#[test]
fn answered_workspace_admission_cannot_leave_an_unjournaled_domain_batch() {
    let (store, user, thread) = store_with_worktree();
    let admission = admission(
        "batch_cancelled",
        &user,
        &[("run_a", "codex", "gpt-5", 200)],
    );
    store
        .claim_review_admission(
            "op_cancelled",
            &admission.batch_id,
            &user,
            ReviewScope::Workspace,
            &thread,
            "request-hash",
        )
        .expect("claim");
    store
        .settle_review_admission("op_cancelled", false, Some("review_stopped"))
        .expect("stop");

    assert!(!store
        .admit_workspace_review_with_journal("op_cancelled", "epoch-1", &admission)
        .expect("lost admission"));
    assert!(store
        .workspace_review_batches(&user, &thread)
        .expect("batches")
        .is_empty());
    assert!(store
        .journaled_runs_for_user(&user)
        .expect("journal")
        .is_empty());
}

#[test]
fn plan_intent_remembers_the_exact_replay_and_a_pre_admission_stop() {
    let (store, user) = store_with_user();
    store
        .claim_review_admission(
            "op_plan",
            "batch_plan",
            &user,
            ReviewScope::Plan,
            "plan_1",
            "request-hash",
        )
        .expect("claim");
    let records = ["run_a", "run_b"]
        .iter()
        .enumerate()
        .map(|(order, run_id)| RunRecord {
            run_id: (*run_id).into(),
            batch_id: "batch_plan".into(),
            user_id: user.clone(),
            scope: ReviewScope::Plan,
            scope_id: "plan_1".into(),
            reviewer_order: order as i64,
            output_path_relative: format!("{run_id}.json"),
            process_epoch: "epoch-1".into(),
            remote_admission_started: false,
            domain_admitted: false,
            stop_requested: false,
            settlement: Some(PlanSettlementIdentity {
                organization_id: "org_1".into(),
                plan_revision_id: "revision_1".into(),
                harness_id: "codex".into(),
                model_id: "gpt-5".into(),
            }),
        })
        .collect::<Vec<_>>();
    store
        .record_plan_review_admission_runs(&records)
        .expect("intent");
    assert!(store
        .begin_plan_remote_admission("op_plan", &user, "batch_plan")
        .expect("mark submitted"));
    assert!(store
        .request_stop_for_unconfirmed_plan_run(&user, "run_b")
        .expect("stop"));
    assert!(store
        .confirm_plan_review_admission("op_plan", &user, "batch_plan", records.len())
        .expect("confirm"));

    let journaled = store.journaled_runs_for_user(&user).expect("journal");
    assert!(journaled
        .iter()
        .all(|record| { record.remote_admission_started && record.domain_admitted }));
    assert!(
        journaled
            .iter()
            .find(|record| record.run_id == "run_b")
            .expect("stopped record")
            .stop_requested
    );
}

#[test]
fn stale_workspace_cleanup_obligation_survives_until_explicitly_retired() {
    let (store, user, thread) = store_with_worktree();
    store
        .record_workspace_review_cleanup("batch_cleanup", &user, &thread, "epoch-old")
        .expect("record cleanup");
    store
        .set_workspace_review_cleanup_tree("batch_cleanup", "tree_1")
        .expect("tree");
    let stale = store
        .stale_workspace_review_cleanups(&user, "epoch-current")
        .expect("stale cleanup");
    assert_eq!(stale.len(), 1);
    assert_eq!(stale[0].tree_oid.as_deref(), Some("tree_1"));
    assert_eq!(
        store
            .workspace_review_cleanups_for_thread(&user, &thread)
            .expect("thread cleanup"),
        vec![("batch_cleanup".to_string(), Some("tree_1".to_string()))],
        "archive must find captures that failed before a workspace batch existed"
    );
    assert_eq!(
        store
            .workspace_review_worktrees_for_repository(&user, "repo_1")
            .expect("repository cleanup"),
        vec![(thread.clone(), "/tmp/exec-wt".to_string())],
        "repository unregister must find the same pre-admission capture"
    );

    store
        .forget_workspace_review_cleanup("batch_cleanup")
        .expect("retire only after cleanup");
    assert!(store
        .stale_workspace_review_cleanups(&user, "epoch-current")
        .expect("stale cleanup")
        .is_empty());
}

#[test]
fn a_batch_is_running_until_every_reviewer_is_terminal() {
    let (store, user, thread) = store_with_worktree();
    store
        .admit_workspace_review(&admission(
            "batch_1",
            &user,
            &[
                ("run_a", "codex", "gpt-5", 67),
                ("run_b", "claude", "opus", 67),
                ("run_c", "pi", "gpt-5", 66),
            ],
        ))
        .expect("admit");

    let batches = store
        .workspace_review_batches(&user, &thread)
        .expect("read");
    assert_eq!(batches.len(), 1);
    assert_eq!(batches[0].state, "running");
    assert_eq!(batches[0].runs.len(), 3);
    assert!(
        batches[0].runs.iter().all(|run| run.state == "queued"),
        "every reviewer is durable before any session exists"
    );
    assert_eq!(batches[0].runs[0].reviewer_order, 0);

    assert!(store.start_workspace_review_run("run_a").expect("start"));
    store
        .settle_workspace_review_run(
            "run_a",
            "succeeded",
            None,
            &[comment("c1", Some("src/a.ts"))],
        )
        .expect("settle");
    store
        .settle_workspace_review_run("run_b", "failed", Some("review_timed_out"), &[])
        .expect("settle");

    // One unfinished reviewer keeps the batch running, and a partial batch
    // keeps the comments its finished peers produced.
    let batches = store
        .workspace_review_batches(&user, &thread)
        .expect("read");
    assert_eq!(batches[0].state, "running");
    assert_eq!(
        store
            .workspace_review_comments(&user, "batch_1")
            .expect("comments")
            .len(),
        1
    );

    store
        .settle_workspace_review_run("run_c", "stopped", Some("review_stopped"), &[])
        .expect("settle");
    let batches = store
        .workspace_review_batches(&user, &thread)
        .expect("read");
    assert_eq!(batches[0].state, "completed");
    assert!(batches[0].completed_at.is_some());
}

#[test]
fn a_run_settles_exactly_once_and_within_its_own_allotment() {
    let (store, user, _) = store_with_worktree();
    store
        .admit_workspace_review(&admission(
            "batch_1",
            &user,
            &[("run_a", "codex", "gpt-5", 2)],
        ))
        .expect("admit");

    // One reviewer cannot store more than it was promised, and a refused
    // ingest leaves the run unsettled rather than half-recorded.
    assert!(store
        .settle_workspace_review_run(
            "run_a",
            "succeeded",
            None,
            &[
                comment("c1", Some("a.ts")),
                comment("c2", Some("b.ts")),
                comment("c3", None)
            ],
        )
        .is_err());
    assert_eq!(
        store
            .workspace_review_comments(&user, "batch_1")
            .expect("comments")
            .len(),
        0
    );

    assert!(store
        .settle_workspace_review_run("run_a", "succeeded", None, &[comment("c1", Some("a.ts"))])
        .expect("settle"));
    // A late arrival - a timeout racing a success - closes its resources
    // but must not rewrite the outcome or duplicate the comments.
    assert!(!store
        .settle_workspace_review_run("run_a", "failed", Some("review_timed_out"), &[])
        .expect("late settle"));
    let comments = store
        .workspace_review_comments(&user, "batch_1")
        .expect("comments");
    assert_eq!(comments.len(), 1);
    assert_eq!(comments[0].harness_id, "codex");

    // Starting a settled run is a race admission lost, not a transition.
    assert!(!store.start_workspace_review_run("run_a").expect("start"));
}

#[test]
fn history_is_bounded_but_never_removes_a_review_still_running() {
    let (store, user, thread) = store_with_worktree();
    // One running batch, then more completed ones than history retains.
    store
        .admit_workspace_review(&admission(
            "batch_running",
            &user,
            &[("run_live", "codex", "gpt-5", 200)],
        ))
        .expect("admit");
    for index in 0..RETAINED_BATCHES_PER_WORKTREE + 3 {
        let batch = format!("batch_{index}");
        let run = format!("run_{index}");
        store
            .admit_workspace_review(&admission(
                &batch,
                &user,
                &[(run.as_str(), "codex", "gpt-5", 200)],
            ))
            .expect("admit");
        store
            .settle_workspace_review_run(&run, "succeeded", None, &[])
            .expect("settle");
    }

    let batches = store
        .workspace_review_batches(&user, &thread)
        .expect("read");
    assert!(
        batches.iter().any(|batch| batch.id == "batch_running"),
        "a review whose reviewer is still working must never be pruned"
    );
    let completed = batches
        .iter()
        .filter(|batch| batch.state == "completed")
        .count();
    assert_eq!(completed, RETAINED_BATCHES_PER_WORKTREE);
    assert!(
        !batches.iter().any(|batch| batch.id == "batch_0"),
        "the oldest completed review is the first to go"
    );
}

#[test]
fn deleting_a_batch_takes_its_runs_and_comments_with_it() {
    let (store, user, _) = store_with_worktree();
    store
        .admit_workspace_review(&admission(
            "batch_1",
            &user,
            &[("run_a", "codex", "gpt-5", 200)],
        ))
        .expect("admit");
    store
        .settle_workspace_review_run("run_a", "succeeded", None, &[comment("c1", Some("a.ts"))])
        .expect("settle");

    // Cleanup needs the identifiers before the rows go, because the on-disk
    // export and the Git pin are named by them and nothing else knows.
    let owned = store
        .workspace_review_batches_for_thread(&user, "thread_1")
        .expect("ids");
    assert_eq!(
        owned,
        vec![("batch_1".to_string(), "tree-batch_1".to_string())]
    );

    // Rows go declaratively with their worktree, through the schema's own
    // cascades, rather than through application code that could forget a
    // table.
    let connection = store.connection.lock().unwrap();
    connection
        .execute("DELETE FROM threads WHERE id='thread_1'", [])
        .unwrap();
    for table in [
        "workspace_review_batches",
        "workspace_review_runs",
        "workspace_review_comments",
    ] {
        let remaining: i64 = connection
            .query_row(&format!("SELECT count(*) FROM {table}"), [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(remaining, 0, "{table} must cascade with the worktree");
    }
}

#[test]
fn workspace_reviews_are_scoped_to_the_account_that_created_them() {
    let (store, user, thread) = store_with_worktree();
    store
        .admit_workspace_review(&admission(
            "batch_1",
            &user,
            &[("run_a", "codex", "gpt-5", 200)],
        ))
        .expect("admit");
    store
        .settle_workspace_review_run("run_a", "succeeded", None, &[comment("c1", Some("a.ts"))])
        .expect("settle");

    assert!(store
        .workspace_review_batches("user_someone_else", &thread)
        .expect("read")
        .is_empty());
    assert!(
        store
            .workspace_review_comments("user_someone_else", "batch_1")
            .expect("comments")
            .is_empty(),
        "another account must not read this machine's review of someone's code"
    );
}

#[test]
fn two_reviewers_may_choose_the_same_comment_id() {
    let (store, user, _) = store_with_worktree();
    store
        .admit_workspace_review(&admission(
            "batch_1",
            &user,
            &[
                ("run_a", "codex", "gpt-5", 100),
                ("run_b", "claude", "opus", 100),
            ],
        ))
        .expect("admit");

    // Reviewers choose their own comment ids independently, so two of them
    // picking `c1` is ordinary, not a conflict. Before the stored id was
    // scoped by run, the second reviewer's whole result was rejected on a
    // primary key and its run settled as a failure it did not cause.
    store
        .settle_workspace_review_run("run_a", "succeeded", None, &[comment("c1", Some("a.ts"))])
        .expect("first reviewer");
    store
        .settle_workspace_review_run("run_b", "succeeded", None, &[comment("c1", Some("b.ts"))])
        .expect("second reviewer");

    let comments = store
        .workspace_review_comments(&user, "batch_1")
        .expect("comments");
    assert_eq!(comments.len(), 2);
    assert_eq!(
        comments
            .iter()
            .map(|comment| comment.id.clone())
            .collect::<std::collections::HashSet<_>>()
            .len(),
        2,
        "each stored comment keeps its own identity"
    );
}

#[test]
fn a_journaled_run_carries_what_a_later_settlement_needs() {
    let (store, user) = store_with_user();
    let identity = PlanSettlementIdentity {
        organization_id: "org_1".into(),
        plan_revision_id: "rev_1".into(),
        harness_id: "codex".into(),
        model_id: "gpt-5".into(),
    };
    store
        .record_review_run(&RunRecord {
            run_id: "run_1".into(),
            batch_id: "batch_1".into(),
            user_id: user.clone(),
            scope: ReviewScope::Plan,
            scope_id: "plan_1".into(),
            reviewer_order: 0,
            output_path_relative: "run_1.json".into(),
            process_epoch: "epoch-1".into(),
            remote_admission_started: true,
            domain_admitted: true,
            stop_requested: false,
            settlement: Some(identity.clone()),
        })
        .expect("journal");

    // Stop on a queued run, and recovery after a restart, both settle from
    // outside the task that started the run. Without these four
    // identifiers there is nothing to settle with.
    let journaled = store.journaled_runs_for_user(&user).expect("read");
    assert_eq!(journaled.len(), 1);
    assert_eq!(journaled[0].settlement.as_ref(), Some(&identity));
    assert!(
        store
            .journaled_runs_for_user("user_someone_else")
            .expect("read")
            .is_empty(),
        "another account must not be able to settle these runs"
    );
}

#[test]
fn consent_is_per_provider_and_expires_with_its_version() {
    let (store, user) = store_with_user();

    assert!(!store.has_review_consent(&user, "codex", 1).expect("read"));
    store
        .grant_review_consent(&user, "codex", 1)
        .expect("grant");
    assert!(store.has_review_consent(&user, "codex", 1).expect("read"));
    assert!(
        !store.has_review_consent(&user, "claude", 1).expect("read"),
        "approving one provider approves only that provider"
    );
    assert!(
        !store.has_review_consent(&user, "codex", 2).expect("read"),
        "a wider disclosure needs its own approval"
    );
    assert!(
        !store
            .has_review_consent("user_someone_else", "codex", 1)
            .expect("read"),
        "consent belongs to the person who gave it"
    );

    assert_eq!(
        store.review_consented_harnesses(&user, 1).expect("list"),
        vec!["codex".to_string()]
    );
    store.revoke_review_consent(&user).expect("revoke");
    assert!(!store.has_review_consent(&user, "codex", 1).expect("read"));
}

#[test]
fn a_pending_delivery_is_remembered_across_a_restart() {
    let (store, user) = store_with_user();
    store
        .record_review_run(&RunRecord {
            run_id: "run_1".into(),
            batch_id: "batch_1".into(),
            user_id: user.clone(),
            scope: ReviewScope::Plan,
            scope_id: "plan_1".into(),
            reviewer_order: 0,
            output_path_relative: "run_1.json".into(),
            process_epoch: "epoch-1".into(),
            remote_admission_started: true,
            domain_admitted: true,
            stop_requested: false,
            settlement: Some(PlanSettlementIdentity {
                organization_id: "org_1".into(),
                plan_revision_id: "rev_1".into(),
                harness_id: "codex".into(),
                model_id: "gpt-5".into(),
            }),
        })
        .expect("run");
    store
        .set_review_run_delivery_pending("run_1", true)
        .expect("pending");

    let stale = store.stale_review_runs(&user, "epoch-2").expect("stale");
    assert_eq!(stale.len(), 1, "delivery recovery retains the run journal");
}
