//! The rules that turn stored facts into one chat's processing state.
use exec_memory_protocol::{ChatProcessing, ChatProcessingState as State, ProcessingStage};
use exec_memoryd::curation::holds::{HoldKind, UNCONFIRMED};
use exec_memoryd::processing::derive::{derive, ChatFacts, HoldFacts, JobFacts};
use exec_memoryd::processing::result::summarize;
use serde_json::json;

const NOW: i64 = 1_000;

fn facts() -> ChatFacts {
    ChatFacts {
        trajectory_id: "chat".into(),
        judged_at: None,
        judgement: None,
        last_event_at: None,
        hold: None,
        job: None,
    }
}

fn job(status: &str) -> JobFacts {
    JobFacts {
        status: status.into(),
        stage: None,
        completed_units: None,
        total_units: None,
        blocked_reason: None,
        diagnostic_code: None,
        not_before: 0,
    }
}

fn blocked(reason: &str, not_before: i64) -> JobFacts {
    JobFacts {
        blocked_reason: Some(reason.into()),
        not_before,
        ..job("blocked")
    }
}

fn hold(kind: HoldKind, code: Option<&str>) -> Option<HoldFacts> {
    Some(HoldFacts {
        kind,
        code: code.map(str::to_string),
    })
}

fn view(facts: ChatFacts) -> ChatProcessing {
    derive(&facts, NOW)
}

#[test]
fn a_chat_with_no_history_waits_for_the_schedule_and_can_be_started_or_skipped() {
    let chat = view(facts());
    assert_eq!(chat.state, State::Waiting);
    assert!(chat.can_process && chat.can_skip);
    assert!(chat.next_try_at.is_none() && chat.reason.is_none());
}

#[test]
fn a_running_attempt_reports_its_stage_and_progress_and_cannot_be_started_again() {
    for status in ["leased", "running"] {
        let chat = view(ChatFacts {
            job: Some(JobFacts {
                stage: Some("l4".into()),
                completed_units: Some(1),
                total_units: Some(3),
                ..job(status)
            }),
            ..facts()
        });
        assert_eq!(chat.state, State::Processing);
        assert_eq!(chat.stage, Some(ProcessingStage::Writing));
        assert_eq!(chat.progress.map(|p| (p.done, p.total)), Some((1, 3)));
        assert!(!chat.can_process && chat.can_skip);
    }
}

#[test]
fn a_running_attempt_outranks_a_hold_and_a_result() {
    let chat = view(ChatFacts {
        job: Some(job("running")),
        hold: hold(HoldKind::Failed, Some("bad_output")),
        judged_at: Some(10),
        ..facts()
    });
    assert_eq!(chat.state, State::Processing);
    assert!(chat.result.is_none());
}

#[test]
fn an_attempt_between_stages_still_reads_as_processing() {
    let between = JobFacts {
        stage: Some("l2".into()),
        ..job("queued")
    };
    let chat = view(ChatFacts {
        job: Some(between.clone()),
        ..facts()
    });
    assert_eq!(chat.state, State::Processing);
    assert_eq!(chat.stage, Some(ProcessingStage::Checking));
    let backing_off = JobFacts {
        not_before: NOW + 60,
        ..between
    };
    let chat = view(ChatFacts {
        job: Some(backing_off),
        ..facts()
    });
    assert_eq!(
        chat.state,
        State::Waiting,
        "a retry that is waiting is not running"
    );
}

#[test]
fn only_reasons_a_person_can_fix_ask_for_them() {
    for reason in [
        "sign_in",
        "no_writer",
        "writer_not_installed",
        "writer_disabled",
        "writer_signed_out",
        "writer_no_credits",
        "writer_unsupported",
        "writer_account_changed",
    ] {
        let chat = view(ChatFacts {
            job: Some(blocked(reason, 0)),
            ..facts()
        });
        assert_eq!(chat.state, State::NeedsYou, "{reason}");
        assert_eq!(chat.reason.as_deref(), Some(reason));
        assert!(chat.can_process && chat.can_skip, "{reason}");
    }
    for reason in [
        "connection",
        "lesson_limit",
        "writer_timed_out",
        "writer_unavailable",
    ] {
        let chat = view(ChatFacts {
            job: Some(blocked(reason, 0)),
            ..facts()
        });
        assert_eq!(chat.state, State::Waiting, "{reason}");
    }
}

#[test]
fn waiting_can_be_hurried_only_while_a_timer_is_running() {
    let timed = view(ChatFacts {
        job: Some(blocked("connection", NOW + 120)),
        ..facts()
    });
    assert_eq!(timed.next_try_at, Some(NOW + 120));
    assert!(timed.can_process && timed.can_skip);
    let due = view(ChatFacts {
        job: Some(job("queued")),
        ..facts()
    });
    assert_eq!(due.state, State::Waiting);
    assert_eq!(due.next_try_at, None);
    assert!(
        !due.can_process && due.can_skip,
        "it is about to start by itself"
    );
}

#[test]
fn diagnostics_the_interface_has_no_words_for_are_withheld() {
    let chat = view(ChatFacts {
        job: Some(JobFacts {
            diagnostic_code: Some("model said: here is your private text".into()),
            ..job("queued")
        }),
        ..facts()
    });
    assert_eq!(chat.reason, None);
    let chat = view(ChatFacts {
        hold: hold(HoldKind::Failed, Some("model said: private")),
        ..facts()
    });
    assert_eq!(chat.state, State::CouldntFinish);
    assert_eq!(chat.reason, None);
}

#[test]
fn a_failed_chat_can_be_retried_unless_its_result_is_unconfirmed() {
    let failed = view(ChatFacts {
        hold: hold(HoldKind::Failed, Some("bad_output")),
        ..facts()
    });
    assert_eq!(failed.state, State::CouldntFinish);
    assert_eq!(failed.reason.as_deref(), Some("bad_output"));
    assert!(failed.can_process && failed.can_skip);
    let unconfirmed = view(ChatFacts {
        hold: hold(HoldKind::Failed, Some(UNCONFIRMED)),
        ..facts()
    });
    assert_eq!(unconfirmed.reason.as_deref(), Some(UNCONFIRMED));
    assert!(!unconfirmed.can_process && unconfirmed.can_skip);
}

#[test]
fn a_skipped_chat_can_be_processed_unless_skipping_hid_an_unconfirmed_result() {
    let skipped = view(ChatFacts {
        hold: hold(HoldKind::Skipped, None),
        ..facts()
    });
    assert_eq!(skipped.state, State::Skipped);
    assert!(skipped.can_process && !skipped.can_skip);
    let protected = view(ChatFacts {
        hold: hold(HoldKind::Skipped, Some(UNCONFIRMED)),
        ..facts()
    });
    assert_eq!(protected.state, State::Skipped);
    assert_eq!(protected.reason.as_deref(), Some(UNCONFIRMED));
    assert!(
        !protected.can_process,
        "skipping never makes an uncertain chat safe"
    );
}

#[test]
fn a_judged_chat_is_done_and_notices_messages_that_arrived_since() {
    let done = view(ChatFacts {
        judged_at: Some(100),
        judgement: Some(json!({ "gate_reason": "too_short" })),
        last_event_at: Some(100),
        ..facts()
    });
    assert_eq!(done.state, State::Done);
    assert!(!done.new_activity && done.can_process && !done.can_skip);
    assert_eq!(done.result.unwrap().finished_at, 100);
    let newer = view(ChatFacts {
        judged_at: Some(100),
        last_event_at: Some(101),
        ..facts()
    });
    assert!(newer.new_activity);
    assert!(
        newer.result.is_none(),
        "an unreadable judgement still counts as done"
    );
}

#[test]
fn results_are_read_from_both_stored_shapes() {
    let writer = |candidate: serde_json::Value, outcome: serde_json::Value| {
        summarize(
            &json!({ "lesson": {}, "candidate_id": candidate, "outcome": outcome }),
            5,
        )
    };
    assert_eq!(writer(json!("cand-1"), json!(null)).suggested, 1);
    assert!(writer(json!(null), json!({ "outcome": "confirmed" })).already_known);
    assert!(writer(json!(null), json!({ "outcome": "blocked_archived" })).blocked_by_archive);
    let gated = summarize(
        &json!({ "answers": {}, "gate_reason": { "kind": "low_reuse_or_evidence" } }),
        5,
    );
    assert_eq!(
        (gated.suggested, gated.already_known, gated.blocked_by_archive),
        (0, false, false),
        "a chat the gate closed finished with nothing to review, whatever shape the reason is stored in"
    );
    let legacy = summarize(&json!({ "suggested": 3, "already_known": true }), 5);
    assert_eq!((legacy.suggested, legacy.already_known), (3, true));
}
