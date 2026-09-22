use super::*;
use crate::store::Store;

const NOW: i64 = 1_700_000_000_000;

fn fixture() -> (Store, Admission) {
    let store = Store::open_in_memory().unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "INSERT INTO users(id,email,updated_at,last_seen_at)
               VALUES('user-1','a@example.com',1,1);
             INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
               VALUES('repo-1','user-1','Exec','local','/tmp/x','main',1,1);
             INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
               VALUES('thread-1','repo-1','user-1','T',1,1,1,'b','/tmp/x');
             INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at)
               VALUES('parent-1','thread-1','user-1','T','codex','generated',1,1);
             INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at)
               VALUES('child-1','thread-1','user-1','Worker','codex','generated',1,1);",
        )
        .unwrap();
    let AdmissionOutcome::Admitted(admission) = store
        .admit_worker(&AdmitWorker {
            user_id: "user-1",
            thread_id: "thread-1",
            parent_conversation_id: "parent-1",
            role_id: "reviewer",
            role_name: "Reviewer",
            mutation_capability: MutationCapability::ReadOnly,
            planner_capability: false,
            candidate_position: 0,
            interface_mode: InterfaceMode::Managed,
            harness_id: "codex",
            model_id: None,
            model_effort: None,
            title: "Inspect",
            task: "Inspect the change.",
            exec_task_id: None,
            delegation_receipt_id: None,
            limits: AdmissionLimits {
                max_active_workers: 4,
                max_active_mutation_workers: 1,
                delegation_enabled: true,
            },
            now_ms: NOW,
        })
        .unwrap()
    else {
        panic!("fixture worker must be admitted");
    };
    store
        .bind_worker_attempt(
            &admission.worker_id,
            admission.generation,
            Some("child-1"),
            None,
            NOW,
        )
        .unwrap();
    (store, admission)
}

fn write_two_turns(store: &Store, current_message: Option<&str>) {
    let assistant = current_message.map(|message| {
        format!(
            "INSERT INTO conversation_items(id,conversation_id,user_id,sequence,source,kind,turn_id,content_origin,text_content,created_at)
             VALUES('current-assistant','child-1','user-1',4,'harness','assistant_message','turn-current','harness_generated','{message}',1);"
        )
    });
    store
        .lock_connection()
        .unwrap()
        .execute_batch(&format!(
            "INSERT INTO conversation_items(id,conversation_id,user_id,sequence,source,kind,content_origin,text_content,created_at)
               VALUES('old-user','child-1','user-1',1,'user','user_message','human_provided','old prompt',1);
             INSERT INTO conversation_turns(id,conversation_id,user_item_id,ordinal,harness_id,started_at,created_at)
               VALUES('turn-old','child-1','old-user',1,'codex',1,1);
             INSERT INTO conversation_items(id,conversation_id,user_id,sequence,source,kind,turn_id,content_origin,text_content,created_at)
               VALUES('old-assistant','child-1','user-1',2,'harness','assistant_message','turn-old','harness_generated','old result',1),
                     ('current-user','child-1','user-1',3,'user','user_message',NULL,'human_provided','current prompt',1);
             INSERT INTO conversation_turns(id,conversation_id,user_item_id,ordinal,harness_id,started_at,created_at)
               VALUES('turn-current','child-1','current-user',2,'codex',1,1);{}",
            assistant.unwrap_or_default(),
        ))
        .unwrap();
}

#[test]
fn an_idle_worker_conversation_delivers_a_fallback_without_settling() {
    let (store, admission) = fixture();
    write_two_turns(&store, Some("current result"));

    // The worker finished its turn and went idle without running `report`.
    // Capturing on turn completion must deliver its final message to the
    // parent, while the attempt stays alive for any follow-up message.
    let captured = store
        .capture_managed_worker_fallback_for_conversation("child-1", NOW + 1)
        .unwrap();
    assert!(
        captured,
        "an idle worker's final message must become a report"
    );

    let delivery = store
        .worker_delivery_status(&admission.worker_id, admission.generation)
        .unwrap();
    assert_eq!(delivery.result_source, ResultSource::Fallback);
    assert_eq!(
        delivery.current_report_summary.as_deref(),
        Some("current result"),
    );

    // The attempt is not settled: it keeps its conversation binding so the
    // parent can still message it.
    let scope = store
        .worker_scope("user-1", &admission.worker_id)
        .unwrap()
        .unwrap();
    assert_eq!(scope.conversation_id.as_deref(), Some("child-1"));

    // Idempotent: the same idle message does not spawn a second report.
    let again = store
        .capture_managed_worker_fallback_for_conversation("child-1", NOW + 2)
        .unwrap();
    assert!(!again, "the same final message must not report twice");
}

#[test]
fn a_harness_failure_is_delivered_to_the_parent_verbatim() {
    let (store, admission) = fixture();
    // No assistant text at all - the coding agent died before answering.
    let vendor = "You've hit your usage limit. Try again after 3pm.";

    let captured = store
        .capture_worker_failure_for_conversation("child-1", vendor, NOW + 1)
        .unwrap();
    assert!(captured, "a dead coding agent must still report why");

    let delivery = store
        .worker_delivery_status(&admission.worker_id, admission.generation)
        .unwrap();
    assert_eq!(delivery.result_source, ResultSource::Fallback);
    // Verbatim: Exec does not classify or rewrite the vendor's words.
    assert_eq!(delivery.current_report_summary.as_deref(), Some(vendor));

    // Idempotent: the identical failure does not report twice.
    let again = store
        .capture_worker_failure_for_conversation("child-1", vendor, NOW + 2)
        .unwrap();
    assert!(!again);
}

#[test]
fn a_harness_failure_never_clobbers_an_explicit_final_report() {
    let (store, admission) = fixture();
    write_two_turns(&store, Some("the real answer"));
    // The worker delivered a genuine final report before a late close error.
    store
        .record_worker_report(
            ReportInput {
                worker_id: &admission.worker_id,
                generation: admission.generation,
                request_id: "req-final",
                summary: "the real answer",
                kind: ReportKind::Final,
                artifacts_json: "[]",
            },
            NOW + 1,
        )
        .unwrap();

    let captured = store
        .capture_worker_failure_for_conversation("child-1", "Codex stopped unexpectedly.", NOW + 2)
        .unwrap();
    assert!(
        !captured,
        "a late close error must not overwrite a real report"
    );

    let delivery = store
        .worker_delivery_status(&admission.worker_id, admission.generation)
        .unwrap();
    assert_eq!(delivery.result_source, ResultSource::Explicit);
    assert_eq!(
        delivery.current_report_summary.as_deref(),
        Some("the real answer")
    );
}

#[test]
fn an_empty_harness_failure_message_delivers_nothing() {
    let (store, admission) = fixture();
    let captured = store
        .capture_worker_failure_for_conversation("child-1", "   ", NOW + 1)
        .unwrap();
    assert!(!captured);
    let delivery = store
        .worker_delivery_status(&admission.worker_id, admission.generation)
        .unwrap();
    assert_eq!(delivery.result_source, ResultSource::None);
}

#[test]
fn fallback_capture_ignores_a_conversation_that_is_not_a_worker() {
    let (store, _admission) = fixture();
    let captured = store
        .capture_managed_worker_fallback_for_conversation("parent-1", NOW + 1)
        .unwrap();
    assert!(!captured);
}

#[test]
fn fallback_never_uses_an_assistant_message_from_a_previous_turn() {
    let (store, admission) = fixture();
    write_two_turns(&store, None);

    store
        .settle_worker_attempt(
            &admission.worker_id,
            admission.generation,
            "succeeded",
            None,
            NOW + 1,
        )
        .unwrap();
    let delivery = store
        .worker_delivery_status(&admission.worker_id, admission.generation)
        .unwrap();
    assert_eq!(delivery.result_source, ResultSource::TerminalReceipt);
    assert_eq!(delivery.current_report_summary, None);
}

#[test]
fn fallback_captures_only_the_current_turn_message() {
    let (store, admission) = fixture();
    write_two_turns(&store, Some("current result"));

    store
        .settle_worker_attempt(
            &admission.worker_id,
            admission.generation,
            "succeeded",
            None,
            NOW + 1,
        )
        .unwrap();
    let delivery = store
        .worker_delivery_status(&admission.worker_id, admission.generation)
        .unwrap();
    assert_eq!(delivery.result_source, ResultSource::Fallback);
    assert_eq!(
        delivery.current_report_summary.as_deref(),
        Some("current result")
    );
}

#[test]
fn question_timeout_never_captures_a_last_assistant_message_as_a_result() {
    let (store, admission) = fixture();
    write_two_turns(&store, Some("Which branch should I inspect?"));

    store
        .settle_worker_attempt(
            &admission.worker_id,
            admission.generation,
            "stopped",
            Some("parent_question_timeout"),
            NOW + 1,
        )
        .unwrap();
    let delivery = store
        .worker_delivery_status(&admission.worker_id, admission.generation)
        .unwrap();
    assert_eq!(delivery.result_source, ResultSource::TerminalReceipt);
    assert_eq!(delivery.current_report_summary, None);
}
