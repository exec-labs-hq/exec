use super::*;
use crate::harness_host::protocol::{
    HarnessEvent, HarnessEventEnvelope, TurnEvent, TurnEventStatus,
};
use crate::store::tests::store_with_conversation;
use crate::store::{Thread, ThreadKind};

fn prepared_store(thread_id: &str) -> Store {
    let store = store_with_conversation();
    if thread_id == "task-scope-1" {
        store
            .insert_plain_task_thread(
                "user-1",
                &Thread {
                    loop_info: None,
                    id: thread_id.into(),
                    repository_id: None,
                    kind: ThreadKind::Task,
                    title: "Tasks".into(),
                    branch: String::new(),
                    worktree_path: "/managed/work/task-scope-1".into(),
                    last_active: 1,
                    pinned: false,
                    created_at: 1,
                    updated_at: 1,
                    state: "active".into(),
                    archive_commit: None,
                    archived_at: None,
                },
            )
            .unwrap();
    }
    store
        .create_conversation_binding(NewConversationBinding {
            id: "codex-1",
            thread_id,
            user_id: "user-1",
            title: "Fix the auth bridge",
            title_source: "generated",
            harness_id: "codex",
            selected_model_id: None,
            adapter_version: None,
            transcript_protocol: "v2",
            now: 100,
        })
        .unwrap();
    store
        .bind_native_session(BindNativeSession {
            user_id: "user-1",
            conversation_id: "codex-1",
            native_session_id: Some("native-session-1"),
            selected_model_id: None,
            adapter_version: None,
            binding_generation: 1,
            terminal_assistant_contract: "required",
            native_reconciliation: "full",
            now: 101,
        })
        .unwrap();
    store
        .begin_user_turn(BeginUserTurn {
            item: AppendItem {
                id: "user-message-1",
                conversation_id: "codex-1",
                user_id: "user-1",
                source: ItemSource::User,
                kind: ItemKind::UserMessage,
                native_event_id: None,
                turn_id: None,
                parent_item_id: None,
                content_origin: ContentOrigin::HumanProvided,
                rights_basis: "user_authored",
                text_content: Some("Prepare the migration"),
                payload_json: None,
                now: 102,
            },
            turn: NewTurn {
                id: "turn-1",
                conversation_id: "codex-1",
                user_item_id: "user-message-1",
                native_turn_id: None,
                harness_id: "codex",
                model_id: None,
                adapter_version: None,
                now: 102,
            },
        })
        .unwrap();
    store
}

#[test]
fn terminal_managed_turn_emits_a_project_scoped_completion_hint() {
    let store = prepared_store("thread-1");
    let event = HarnessEventEnvelope {
        event_id: "turn-finished".into(),
        session_id: Some("codex-1".into()),
        binding_generation: Some(1),
        exec_turn_id: Some("turn-1".into()),
        runtime: None,
        sequence: 1,
        at: 200,
        event: HarnessEvent::TurnEvent(TurnEvent {
            kind: "turn".into(),
            native_turn_id: "native-turn-1".into(),
            status: TurnEventStatus::Completed,
        }),
    };

    store.append_harness_event("codex-1", &event, 200).unwrap();

    let completion = store
        .fetch_memory_outbox(10)
        .unwrap()
        .into_iter()
        .find(|record| record.event_kind == "completion_hint")
        .expect("terminal managed turn must emit a completion hint");
    assert_eq!(completion.id, "outbox:completion:turn-finished");
    assert_eq!(completion.harness_id, "codex");
    assert_eq!(completion.native_session_id, "native-session-1");
    assert_eq!(
        completion.project_id.as_deref(),
        Some("/tmp/exec"),
        "managed events must send the repository path for canonical Memory scoping"
    );
}

#[test]
fn task_harness_events_persist_without_a_repository() {
    let store = prepared_store("task-scope-1");
    let event = HarnessEventEnvelope {
        event_id: "task-turn-finished".into(),
        session_id: Some("codex-1".into()),
        binding_generation: Some(1),
        exec_turn_id: Some("turn-1".into()),
        runtime: None,
        sequence: 1,
        at: 200,
        event: HarnessEvent::TurnEvent(TurnEvent {
            kind: "turn".into(),
            native_turn_id: "native-task-turn-1".into(),
            status: TurnEventStatus::Completed,
        }),
    };

    store.append_harness_event("codex-1", &event, 200).unwrap();

    let outbox = store.fetch_memory_outbox(10).unwrap();
    let turn = outbox
        .into_iter()
        .find(|record| record.event_kind == "turn")
        .expect("a task must persist its turn without a project");
    assert_eq!(turn.native_session_id, "native-session-1");
    assert_eq!(turn.project_id, None);
    assert_eq!(turn.id, "outbox:task-turn-finished");
    let timeline = store
        .conversation_timeline("user-1", "codex-1", 0, 100)
        .unwrap();
    assert!(timeline
        .iter()
        .any(|item| item.id == "event:task-turn-finished"));
}
