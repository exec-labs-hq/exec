#![allow(clippy::unwrap_used, clippy::expect_used)]

use super::*;

/// A registry with three live runs across two accounts and two batches.
fn registry() -> (ReviewCoordinator, Vec<oneshot::Receiver<()>>) {
    let store = Arc::new(crate::store::Store::open_in_memory().expect("store"));
    // The runtime is never exercised by these registry tests; only the live
    // registry and its stop signalling are under test here.
    let runtime = Arc::new(HarnessHostRuntime::new(
        store.clone(),
        std::env::temp_dir().join("exec-review-registry-test"),
        None,
        "test".into(),
    ));
    let coordinator = ReviewCoordinator::new(
        store,
        runtime,
        ReviewCapabilities::detached(crate::paths::PrivateRoots::from_app_data(
            &std::env::temp_dir().join("exec-review-registry-test"),
        )),
    );
    let mut receivers = Vec::new();
    for (run_id, batch_id, user_id) in [
        ("run_a", "batch_1", "user_one"),
        ("run_b", "batch_1", "user_one"),
        ("run_c", "batch_2", "user_two"),
    ] {
        let (sender, receiver) = oneshot::channel();
        coordinator.register(run_id, batch_id, user_id, sender);
        receivers.push(receiver);
    }
    (coordinator, receivers)
}

/// Firing a stop sender is the whole of Stop: the run's own task closes its
/// session and settles it, so a closed channel means the request landed.
fn was_asked_to_stop(receiver: &mut oneshot::Receiver<()>) -> bool {
    !matches!(
        receiver.try_recv(),
        Err(oneshot::error::TryRecvError::Empty)
    )
}

#[test]
fn stopping_a_batch_leaves_every_other_batch_running() {
    let (coordinator, mut receivers) = registry();
    coordinator.signal_stop_batch("batch_1", Some("user_one"));

    assert!(was_asked_to_stop(&mut receivers[0]));
    assert!(was_asked_to_stop(&mut receivers[1]));
    assert!(
        !was_asked_to_stop(&mut receivers[2]),
        "another submission's reviewer must keep working"
    );

    // Stopping twice is a person pressing the button again, not an error.
    coordinator.signal_stop_batch("batch_1", Some("user_one"));
    coordinator.signal_stop("run_a", Some("user_one"));
}

#[test]
fn one_account_cannot_stop_another_accounts_reviewer() {
    let (coordinator, mut receivers) = registry();

    // A run id is an ordinary projection field, not a secret, so naming one
    // must not be enough to end someone else's provider turn.
    coordinator.signal_stop("run_c", Some("user_one"));
    coordinator.signal_stop_batch("batch_2", Some("user_one"));
    assert!(!was_asked_to_stop(&mut receivers[2]));

    coordinator.signal_stop("run_c", Some("user_two"));
    assert!(was_asked_to_stop(&mut receivers[2]));
}

#[test]
fn signing_out_stops_only_the_outgoing_accounts_reviewers() {
    let (coordinator, mut receivers) = registry();
    coordinator.signal_stop_matching(|entry| entry.user_id == "user_one");

    assert!(was_asked_to_stop(&mut receivers[0]));
    assert!(was_asked_to_stop(&mut receivers[1]));
    assert!(
        !was_asked_to_stop(&mut receivers[2]),
        "a review outlives its surface, but it must not outlive its account - \
         and it must not take another account's work with it"
    );
}

#[test]
fn disk_reclamation_can_never_evict_a_batch_a_reviewer_is_reading() {
    let (coordinator, _receivers) = registry();
    let live = coordinator.live_batch_ids();

    assert!(live.contains("batch_1"));
    assert!(live.contains("batch_2"));
    assert!(coordinator.batch_has_live_runs("batch_1"));

    // Once a batch's last reviewer settles, its export has no reader left
    // and becomes reclaimable.
    coordinator.forget("run_c");
    assert!(!coordinator.batch_has_live_runs("batch_2"));
    assert!(!coordinator.live_batch_ids().contains("batch_2"));
    assert!(
        coordinator.batch_has_live_runs("batch_1"),
        "one reviewer settling must not release its peers' source"
    );
}

#[test]
fn stop_is_a_person_decision_and_never_a_failure() {
    assert_eq!(ReviewReason::Stopped.run_state(), "stopped");
    for reason in [
        ReviewReason::TimedOut,
        ReviewReason::SessionLost,
        ReviewReason::OutputInvalid,
        ReviewReason::CapacityUnavailable,
    ] {
        assert_eq!(reason.run_state(), "failed");
    }
}

#[test]
fn every_reason_code_is_from_the_closed_vocabulary() {
    for reason in [
        ReviewReason::HarnessUnavailable,
        ReviewReason::CapacityUnavailable,
        ReviewReason::SessionLost,
        ReviewReason::TimedOut,
        ReviewReason::OutputInvalid,
        ReviewReason::OutputTooLarge,
        ReviewReason::InputMismatch,
        ReviewReason::Stopped,
        ReviewReason::Interrupted,
    ] {
        let code = reason.as_str();
        assert!(
            code.starts_with("review_"),
            "{code} must be recognizable as a review reason"
        );
        assert!(
            bounded_id(code),
            "{code} must be a bounded identifier the service accepts"
        );
    }
}

#[test]
fn stored_workspace_comment_ids_are_valid_at_the_open_finding_boundary() {
    // The UI receives this durable identity from `workspace_review_comments`.
    // Rejecting its separator made every persisted finding impossible to open.
    assert!(bounded_workspace_comment_id("run_pi_1:finding_1"));
    assert!(bounded_workspace_comment_id("run-2:comment-2"));
    assert!(!bounded_workspace_comment_id("finding_1"));
    assert!(!bounded_workspace_comment_id("run_1:comment_1:duplicate"));
    assert!(!bounded_workspace_comment_id("run_1:"));
}

#[test]
fn validator_detail_never_becomes_user_facing_text() {
    // The validator's vocabulary is diagnostic. Only these three public
    // answers exist, so no arbitrary parse detail can reach a person.
    assert_eq!(
        ReviewReason::from_validation("output_too_large"),
        ReviewReason::OutputTooLarge
    );
    assert_eq!(
        ReviewReason::from_validation("stale_revision"),
        ReviewReason::InputMismatch
    );
    assert_eq!(
        ReviewReason::from_validation("identity_mismatch"),
        ReviewReason::InputMismatch
    );
    for opaque in ["parse_error", "duplicate_comment", "who knows", ""] {
        assert_eq!(
            ReviewReason::from_validation(opaque),
            ReviewReason::OutputInvalid
        );
    }
}

#[test]
fn the_request_hash_binds_reviewer_identity_and_order() {
    let a = ReviewerSelection {
        run_id: "run_a".into(),
        harness_id: "codex".into(),
        model_id: "gpt-5".into(),
    };
    let b = ReviewerSelection {
        run_id: "run_b".into(),
        harness_id: "claude".into(),
        model_id: "opus".into(),
    };
    let forward = request_hash("batch_1", "rev_1", &[a.clone(), b.clone()]);

    assert_eq!(
        forward,
        request_hash("batch_1", "rev_1", &[a.clone(), b.clone()]),
        "an identical resubmission must replay, not conflict"
    );
    assert_ne!(
        forward,
        request_hash("batch_1", "rev_1", &[b.clone(), a.clone()]),
        "reviewer order is part of the submission and is preserved in results"
    );
    assert_ne!(
        forward,
        request_hash("batch_1", "rev_2", &[a.clone(), b.clone()]),
        "a different revision is a different review"
    );
}

#[test]
fn workspace_prompt_requests_bounded_evidence_and_suggestion_code() {
    let reviewer = ReviewerSelection {
        run_id: "run_codex".into(),
        harness_id: "codex".into(),
        model_id: "gpt-5.6".into(),
    };

    let prompt = workspace_review_prompt("tree_123", &reviewer, 20);

    assert!(prompt.contains("one or two sentences"));
    assert!(prompt.contains("Evidence:"));
    assert!(prompt.contains("Suggestion:"));
    assert!(prompt.contains("language-tagged code fence"));
    assert!(prompt.contains("3 to 8 lines"));
    assert!(prompt.contains("each body under 4096 bytes"));
}

#[test]
fn a_run_allotment_follows_the_service_and_never_the_client() {
    let reviewers = vec![
        ReviewerSelection {
            run_id: "run_a".into(),
            harness_id: "codex".into(),
            model_id: "gpt-5".into(),
        },
        ReviewerSelection {
            run_id: "run_b".into(),
            harness_id: "claude".into(),
            model_id: "opus".into(),
        },
    ];
    let detail = serde_json::json!({
        "reviewRuns": [
            { "id": "run_b", "commentLimit": 40 },
            { "id": "run_a", "commentLimit": 160 },
        ]
    });
    // Matched by run id, not by position: the service returns runs newest
    // first, which is not submission order.
    assert_eq!(comment_limits(&detail, &reviewers), vec![160, 40]);

    // A response that says nothing falls back to an even split, which can
    // never exceed what the service assigned.
    assert_eq!(
        comment_limits(&serde_json::json!({}), &reviewers),
        vec![100, 100]
    );
}
