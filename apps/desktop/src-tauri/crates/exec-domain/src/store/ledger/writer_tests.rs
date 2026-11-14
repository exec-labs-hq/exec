//! L2 atomic ledger writer.
//!
//! Feature: `planning/features/2026-07-30-worktree-conversation-ledger.md` (L2).
//!
//! Each test names the corruption it prevents. The three the Technical PRD calls
//! out explicitly are idempotency (a replayed native event), ordering (a gapless
//! per-conversation sequence), and crash replay (zero or one complete item).

use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::json;

use super::*;
use crate::harness_host::protocol::{
    HarnessContentBlockStorageV1, HarnessContentBlockV1, HarnessEvent, HarnessEventEnvelope,
    HarnessSafeTarget, ItemUpsertEvent, ItemUpsertEventNormalizedStatus, MessageCompletedEvent,
    MessageDeltaEvent, PhaseChangedEvent, SessionPhase,
};
use crate::store::tests::store_with_conversation;

fn binding<'a>(id: &'a str, harness: &'a str) -> NewConversationBinding<'a> {
    NewConversationBinding {
        id,
        thread_id: "thread-1",
        user_id: "user-1",
        title: "Fix the auth bridge",
        title_source: "generated",
        harness_id: harness,
        selected_model_id: Some("gpt-5-codex"),
        adapter_version: Some("codex-app-server/1.2.3"),
        transcript_protocol: "v2",
        now: 100,
    }
}

fn user_message<'a>(id: &'a str, conversation_id: &'a str, text: &'a str) -> AppendItem<'a> {
    AppendItem {
        id,
        conversation_id,
        user_id: "user-1",
        source: ItemSource::User,
        kind: ItemKind::UserMessage,
        native_event_id: None,
        turn_id: None,
        parent_item_id: None,
        content_origin: ContentOrigin::HumanProvided,
        rights_basis: "user_authored",
        text_content: Some(text),
        payload_json: None,
        now: 100,
    }
}

fn harness_event<'a>(
    id: &'a str,
    conversation_id: &'a str,
    native_event_id: &'a str,
    text: &'a str,
) -> AppendItem<'a> {
    AppendItem {
        id,
        conversation_id,
        user_id: "user-1",
        source: ItemSource::Harness,
        kind: ItemKind::AssistantMessage,
        native_event_id: Some(native_event_id),
        turn_id: None,
        parent_item_id: None,
        content_origin: ContentOrigin::HarnessGenerated,
        rights_basis: "harness_output",
        text_content: Some(text),
        payload_json: None,
        now: 101,
    }
}

fn turn_for<'a>(id: &'a str, user_item_id: &'a str) -> NewTurn<'a> {
    NewTurn {
        id,
        conversation_id: "codex-1",
        user_item_id,
        native_turn_id: None,
        harness_id: "codex",
        model_id: None,
        adapter_version: None,
        now: 200,
    }
}

fn current_item<'a>(
    id: &'a str,
    canonical_key: &'a str,
    revision: i64,
    text: &'a str,
) -> ItemMutation<'a> {
    ItemMutation {
        id,
        conversation_id: "codex-1",
        user_id: "user-1",
        canonical_key,
        turn_id: Some("turn-1"),
        parent_item_id: None,
        source: ItemSource::Harness,
        kind: ItemKind::AssistantMessage,
        semantic_type: "assistant_text",
        revision,
        normalized_status: Some("completed"),
        native_status: Some("completed"),
        content_origin: ContentOrigin::HarnessGenerated,
        rights_basis: "harness_output",
        text_content: Some(text),
        payload_json: None,
        recovered: false,
        post_settlement: false,
        now: 300 + revision,
    }
}

fn store_with_open_turn() -> Store {
    let store = store_with_binding();
    store
        .begin_user_turn(BeginUserTurn {
            item: user_message("user-message-1", "codex-1", "Prepare the migration"),
            turn: turn_for("turn-1", "user-message-1"),
        })
        .unwrap();
    store
}

#[test]
fn idle_reaper_candidates_require_a_quiet_bound_session_without_an_open_turn() {
    let store = store_with_binding();

    assert_eq!(
        store.idle_harness_session_ids("user-1", 200, 16).unwrap(),
        ["codex-1"],
        "a ready native session is eligible only after the full idle window"
    );

    let active = store_with_open_turn();
    assert!(
        active
            .idle_harness_session_ids("user-1", 200, 16)
            .unwrap()
            .is_empty(),
        "the durable open-turn check protects a session even if a live map was lost"
    );
}

/// A conversation with a real harness binding, ready for appends.
fn store_with_binding() -> Store {
    let store = store_with_conversation();
    store
        .create_conversation_binding(binding("codex-1", "codex"))
        .unwrap();
    store
        .bind_native_session(BindNativeSession {
            user_id: "user-1",
            conversation_id: "codex-1",
            native_session_id: Some("thread_abc"),
            selected_model_id: None,
            adapter_version: None,
            binding_generation: 1,
            terminal_assistant_contract: "required",
            native_reconciliation: "full",
            now: 101,
        })
        .unwrap();
    store
}

fn subagent_task_event(
    event_id: &str,
    sequence: i64,
    kind: &str,
    task_status: &str,
    task_id: &str,
) -> HarnessEventEnvelope {
    serde_json::from_value(json!({
        "eventId": event_id,
        "sessionId": "codex-1",
        "bindingGeneration": 1,
        "sequence": sequence,
        "at": 500 + sequence,
        "event": { "kind": "usage", "scope": "thread", "aggregation": "cumulative" },
        "runtime": {
            "v": 1,
            "eventId": event_id,
            "harnessId": "codex",
            "threadId": "thread-1",
            "createdAt": 500 + sequence,
            "type": kind,
            "payload": {
                "taskId": task_id,
                "spawnTurnId": "turn-1",
                "taskLabel": "Planner",
                "taskRole": "Planner",
                "taskStatus": task_status
            }
        }
    }))
    .expect("task runtime event fixture must match the generated Harness Host schema")
}

#[test]
fn subagent_task_projection_is_durable_without_creating_parent_timeline_rows() {
    let store = store_with_open_turn();
    let start = subagent_task_event("task-start", 2, "task.started", "working", "child-planner");
    let completion = subagent_task_event(
        "task-complete",
        3,
        "task.completed",
        "completed",
        "child-planner",
    );

    store
        .append_harness_subagent_task("codex-1", start.runtime.as_ref().unwrap(), 502)
        .unwrap();
    store
        .append_harness_subagent_task("codex-1", completion.runtime.as_ref().unwrap(), 503)
        .unwrap();

    assert_eq!(
        store
            .conversation_timeline("user-1", "codex-1", 0, 100)
            .unwrap()
            .len(),
        1,
        "child task transitions belong to their projection, not the parent transcript",
    );
    let connection = store.connection.lock().unwrap();
    let row: (String, String, String, Option<i64>) = connection
        .query_row(
            "SELECT spawn_turn_id,task_label,status,completed_at \
             FROM harness_subagent_tasks WHERE conversation_id='codex-1' AND task_id='child-planner'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .unwrap();
    assert_eq!(
        row.0, "turn-1",
        "a task remains attached to its original parent turn"
    );
    assert_eq!(row.1, "Planner");
    assert_eq!(row.2, "completed");
    assert_eq!(row.3, Some(503));
    drop(connection);
    assert_eq!(
        store
            .conversation_subagent_tasks("user-1", "codex-1")
            .unwrap(),
        vec![HarnessSubagentTask {
            id: "child-planner".into(),
            spawn_turn_id: "turn-1".into(),
            label: "Planner".into(),
            role: Some("Planner".into()),
            status: "completed".into(),
            started_at: 502,
            updated_at: 503,
            completed_at: Some(503),
        }],
    );
}

#[test]
fn subagent_task_admission_never_evicts_a_live_task() {
    let store = store_with_open_turn();

    for index in 0..64 {
        let task_id = format!("child-{index}");
        let event_id = format!("task-{index}-started");
        let event = subagent_task_event(&event_id, index + 2, "task.started", "working", &task_id);
        assert!(store
            .append_harness_subagent_task("codex-1", event.runtime.as_ref().unwrap(), index + 502)
            .unwrap());
    }

    let sixty_fifth =
        subagent_task_event("task-64-started", 66, "task.started", "working", "child-64");
    assert!(
        !store
            .append_harness_subagent_task("codex-1", sixty_fifth.runtime.as_ref().unwrap(), 566)
            .unwrap(),
        "a 65th task is not admitted while every retained task is live"
    );

    let terminal = subagent_task_event(
        "task-0-completed",
        67,
        "task.completed",
        "completed",
        "child-0",
    );
    assert!(store
        .append_harness_subagent_task("codex-1", terminal.runtime.as_ref().unwrap(), 567)
        .unwrap());

    let admitted_after_terminal =
        subagent_task_event("task-64-retried", 68, "task.started", "working", "child-64");
    assert!(
        store
            .append_harness_subagent_task(
                "codex-1",
                admitted_after_terminal.runtime.as_ref().unwrap(),
                568,
            )
            .unwrap(),
        "a terminal task is evicted to preserve every still-live task"
    );

    let tasks = store
        .conversation_subagent_tasks("user-1", "codex-1")
        .unwrap();
    assert_eq!(tasks.len(), 64);
    assert!(!tasks.iter().any(|task| task.id == "child-0"));
    assert!(tasks.iter().any(|task| task.id == "child-1"));
    assert!(tasks.iter().any(|task| task.id == "child-64"));
}

#[test]
fn settling_a_turn_atomically_terminalizes_each_open_subagent_task() {
    // A parent can finish while a provider leaves children at any non-terminal
    // task state. The one durable settlement transaction must prevent a
    // restored snapshot from ever showing a task still in progress.
    for (terminal_state, expected_task_status) in [
        (TurnTerminalState::Completed, "completed"),
        (TurnTerminalState::Failed, "failed"),
        (TurnTerminalState::Interrupted, "interrupted"),
        (TurnTerminalState::Cancelled, "interrupted"),
    ] {
        let store = store_with_open_turn();
        for (index, status) in [(0, "working"), (1, "waiting"), (2, "idle")] {
            let task_id = format!("child-{index}");
            let started = subagent_task_event(
                &format!("{task_id}-started"),
                2 + index * 2,
                "task.started",
                "working",
                &task_id,
            );
            assert!(store
                .append_harness_subagent_task(
                    "codex-1",
                    started.runtime.as_ref().unwrap(),
                    502 + index * 2,
                )
                .unwrap());

            if status != "working" {
                let updated = subagent_task_event(
                    &format!("{task_id}-updated"),
                    3 + index * 2,
                    "task.updated",
                    status,
                    &task_id,
                );
                assert!(store
                    .append_harness_subagent_task(
                        "codex-1",
                        updated.runtime.as_ref().unwrap(),
                        503 + index * 2,
                    )
                    .unwrap());
            }
        }

        store
            .settle_turn(TurnSettlement {
                turn_id: "turn-1",
                terminal_source_key: "parent-terminal",
                terminal_state,
                now: 600,
            })
            .unwrap();

        type PersistedSubagentTask = (String, String, i64, Option<i64>);

        let connection = store.connection.lock().unwrap();
        let (parent_terminal_state, tasks): (String, Vec<PersistedSubagentTask>) = {
            let parent_terminal_state = connection
                .query_row(
                    "SELECT terminal_state FROM conversation_turns WHERE id='turn-1'",
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            let mut statement = connection
                .prepare(
                    "SELECT task_id,status,updated_at,completed_at \
                     FROM harness_subagent_tasks WHERE spawn_turn_id='turn-1' \
                     ORDER BY task_id",
                )
                .unwrap();
            let tasks = statement
                .query_map([], |row| {
                    Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
                })
                .unwrap()
                .collect::<Result<Vec<_>, _>>()
                .unwrap();
            (parent_terminal_state, tasks)
        };
        assert_eq!(
            parent_terminal_state,
            terminal_state.as_str(),
            "the parent terminal row is committed with its child-task sweep",
        );
        assert_eq!(
            tasks,
            vec![
                (
                    "child-0".into(),
                    expected_task_status.into(),
                    600,
                    Some(600),
                ),
                (
                    "child-1".into(),
                    expected_task_status.into(),
                    600,
                    Some(600),
                ),
                (
                    "child-2".into(),
                    expected_task_status.into(),
                    600,
                    Some(600),
                ),
            ],
            "a {terminal_state:?} parent must leave no child task open",
        );
    }
}

#[test]
fn a_late_unseen_subagent_start_is_ignored_after_parent_settlement() {
    let store = store_with_open_turn();
    store
        .settle_turn(TurnSettlement {
            turn_id: "turn-1",
            terminal_source_key: "parent-terminal",
            terminal_state: TurnTerminalState::Completed,
            now: 600,
        })
        .unwrap();

    let late_start = subagent_task_event(
        "late-child-started",
        2,
        "task.started",
        "working",
        "child-arrived-after-parent",
    );
    assert!(
        !store
            .append_harness_subagent_task("codex-1", late_start.runtime.as_ref().unwrap(), 601)
            .unwrap(),
        "a task first observed after its parent settled cannot create a new spinner",
    );
    assert!(
        store
            .conversation_subagent_tasks("user-1", "codex-1")
            .unwrap()
            .is_empty(),
        "the late task must not be materialized in a restored snapshot",
    );
}

#[test]
fn quarantining_a_binding_atomically_marks_its_open_turn_incomplete() {
    let store = store_with_open_turn();

    store
        .quarantine_host_conversation(
            "codex-1",
            Some("turn-1"),
            crate::store::ledger::QuarantineDiagnostic {
                category: "event_persistence",
                event_id: Some("event-42"),
                detail: Some("too_large:payload_json:16400"),
            },
            400,
        )
        .unwrap();

    let connection = store.connection.lock().unwrap();
    let (binding_state, conversation_state): (String, String) = connection
        .query_row(
            "SELECT binding_state, state FROM conversations WHERE id='codex-1'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    let (integrity_state, integrity_code, integrity_category, integrity_event_id, integrity_detail): (
        String,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
    ) = connection
        .query_row(
            "SELECT integrity_state, integrity_code, integrity_category, integrity_event_id, \
                    integrity_detail FROM conversation_turns WHERE id='turn-1'",
            [],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                ))
            },
        )
        .unwrap();

    assert_eq!(binding_state, "quarantined");
    assert_eq!(conversation_state, "failed");
    assert_eq!(integrity_state, "incomplete");
    assert_eq!(integrity_code.as_deref(), Some("host_session_quarantined"));
    // The specific fault, the offending event, and a content-free detail are
    // durable, so the next quarantine is diagnosable from the record alone.
    assert_eq!(integrity_category.as_deref(), Some("event_persistence"));
    assert_eq!(integrity_event_id.as_deref(), Some("event-42"));
    assert_eq!(
        integrity_detail.as_deref(),
        Some("too_large:payload_json:16400"),
    );
}

#[test]
fn turn_local_persistence_fault_settles_turn_without_quarantining_conversation() {
    let store = store_with_open_turn();

    store
        .fail_host_turn(
            "codex-1",
            Some("turn-1"),
            crate::store::ledger::QuarantineDiagnostic {
                category: "event_persistence",
                event_id: Some("event-42"),
                detail: Some("invalid_event:item upsert requires an exact turn"),
            },
            400,
        )
        .unwrap();

    let connection = store.connection.lock().unwrap();
    let (binding_state, conversation_state): (Option<String>, String) = connection
        .query_row(
            "SELECT binding_state, state FROM conversations WHERE id='codex-1'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    struct TurnIntegrityRow {
        terminal_state: Option<String>,
        integrity_state: String,
        integrity_code: Option<String>,
        integrity_category: Option<String>,
        integrity_event_id: Option<String>,
        integrity_detail: Option<String>,
    }
    let turn: TurnIntegrityRow = connection
        .query_row(
            "SELECT terminal_state, integrity_state, integrity_code, integrity_category, integrity_event_id, \
                    integrity_detail FROM conversation_turns WHERE id='turn-1'",
            [],
            |row| {
                Ok(TurnIntegrityRow {
                    terminal_state: row.get(0)?,
                    integrity_state: row.get(1)?,
                    integrity_code: row.get(2)?,
                    integrity_category: row.get(3)?,
                    integrity_event_id: row.get(4)?,
                    integrity_detail: row.get(5)?,
                })
            },
        )
        .unwrap();

    assert_ne!(binding_state.as_deref(), Some("quarantined"));
    assert_ne!(conversation_state, "failed");
    assert_eq!(turn.terminal_state.as_deref(), Some("failed"));
    assert_eq!(turn.integrity_state, "incomplete");
    assert_eq!(
        turn.integrity_code.as_deref(),
        Some("host_session_quarantined")
    );
    assert_eq!(
        turn.integrity_category.as_deref(),
        Some("event_persistence")
    );
    assert_eq!(turn.integrity_event_id.as_deref(), Some("event-42"));
    assert_eq!(
        turn.integrity_detail.as_deref(),
        Some("invalid_event:item upsert requires an exact turn"),
    );
}

#[test]
fn a_new_binding_starts_in_creating_and_only_becomes_ready_with_a_native_session() {
    let store = store_with_conversation();

    store
        .create_conversation_binding(binding("codex-1", "codex"))
        .unwrap();
    let created = store
        .conversation_binding("user-1", "codex-1")
        .unwrap()
        .expect("binding must exist before the native session does");
    assert_eq!(created.state, "creating");
    assert_eq!(created.native_session_id, None);
    assert_eq!(created.harness_id, "codex");

    store
        .bind_native_session(BindNativeSession {
            user_id: "user-1",
            conversation_id: "codex-1",
            native_session_id: Some("thread_abc"),
            selected_model_id: None,
            adapter_version: None,
            binding_generation: 2,
            terminal_assistant_contract: "required",
            native_reconciliation: "full",
            now: 200,
        })
        .unwrap();
    let ready = store
        .conversation_binding("user-1", "codex-1")
        .unwrap()
        .unwrap();
    assert_eq!(ready.state, "ready");
    assert_eq!(ready.native_session_id.as_deref(), Some("thread_abc"));
    assert_eq!(ready.selected_model_id.as_deref(), Some("gpt-5-codex"));
    assert_eq!(
        ready.adapter_version.as_deref(),
        Some("codex-app-server/1.2.3"),
        "a later bind must not erase the adapter version it was created with"
    );
}

#[test]
fn live_reuse_repairs_only_a_stale_failed_conversation_state() {
    let store = store_with_binding();

    store
        .set_conversation_state("user-1", "codex-1", ConversationState::Failed, 200)
        .unwrap();
    assert!(store
        .repair_failed_conversation_state("user-1", "codex-1", ConversationState::Working, 201)
        .unwrap());
    let repaired = store
        .conversation_binding("user-1", "codex-1")
        .unwrap()
        .unwrap();
    assert_eq!(repaired.state, "working");
    assert_eq!(repaired.native_session_id.as_deref(), Some("thread_abc"));

    store
        .set_conversation_state("user-1", "codex-1", ConversationState::Idle, 202)
        .unwrap();
    assert!(!store
        .repair_failed_conversation_state("user-1", "codex-1", ConversationState::Working, 203)
        .unwrap());
    let current = store
        .conversation_binding("user-1", "codex-1")
        .unwrap()
        .unwrap();
    assert_eq!(current.state, "idle");
    assert_eq!(current.native_session_id.as_deref(), Some("thread_abc"));
}

#[test]
fn live_reuse_does_not_repair_terminal_host_phases() {
    assert_eq!(
        ConversationState::recoverable_from_live_phase(SessionPhase::Working),
        Some(ConversationState::Working),
    );
    assert_eq!(
        ConversationState::recoverable_from_live_phase(SessionPhase::Failed),
        None,
    );
    assert_eq!(
        ConversationState::recoverable_from_live_phase(SessionPhase::Closed),
        None,
    );
}

#[test]
fn a_completed_native_message_is_durable_once_while_streaming_deltas_are_transient() {
    let store = store_with_binding();
    store
        .begin_user_turn(BeginUserTurn {
            item: user_message("user-message-1", "codex-1", "Prepare the migration"),
            turn: turn_for("turn-1", "user-message-1"),
        })
        .unwrap();
    let delta = HarnessEventEnvelope {
        at: 199,
        binding_generation: Some(1),
        event: HarnessEvent::MessageDeltaEvent(MessageDeltaEvent {
            item_id: "native-message-1".into(),
            kind: "message_delta".into(),
            text: "The migration".into(),
        }),
        event_id: "event-delta-1".into(),
        exec_turn_id: Some("turn-1".into()),
        runtime: None,
        sequence: 2,
        session_id: Some("codex-1".into()),
    };
    let completed = HarnessEventEnvelope {
        at: 200,
        binding_generation: Some(1),
        event: HarnessEvent::MessageCompletedEvent(MessageCompletedEvent {
            item_id: "native-message-1".into(),
            kind: "message_completed".into(),
            text: "The migration is ready.".into(),
        }),
        event_id: "event-message-1".into(),
        exec_turn_id: Some("turn-1".into()),
        runtime: None,
        sequence: 3,
        session_id: Some("codex-1".into()),
    };

    store.append_harness_event("codex-1", &delta, 200).unwrap();
    store
        .append_harness_event("codex-1", &completed, 201)
        .unwrap();
    store
        .append_harness_event("codex-1", &completed, 202)
        .unwrap();

    let timeline = store
        .conversation_timeline("user-1", "codex-1", 0, 10)
        .unwrap();
    let assistant: Vec<_> = timeline
        .iter()
        .filter(|item| item.kind == "assistant_message")
        .collect();
    assert_eq!(assistant.len(), 1, "a replay must not duplicate a message");
    assert_eq!(
        assistant[0].text_content.as_deref(),
        Some("The migration is ready.")
    );
    assert_eq!(assistant[0].source, "harness");
}

#[test]
fn item_upsert_commits_item_and_blocks_atomically_and_duplicate_replay_cannot_shrink_content() {
    let store = store_with_open_turn();
    let text_block = HarnessContentBlockV1 {
        block_key: "text".into(),
        complete: true,
        content_model_version: 1,
        label: None,
        media_type: Some("text/plain".into()),
        metadata: None,
        ordinal: 0,
        relation: None,
        revision: 1,
        semantic_type: "assistant.text".into(),
        storage: HarnessContentBlockStorageV1::InlineText {
            text: "Durable answer".into(),
        },
    };
    let invalid_reference = HarnessContentBlockV1 {
        block_key: "source".into(),
        complete: true,
        content_model_version: 1,
        label: None,
        media_type: None,
        metadata: None,
        ordinal: 1,
        relation: Some("source".into()),
        revision: 1,
        semantic_type: "source.reference".into(),
        storage: HarnessContentBlockStorageV1::Reference {
            target: HarnessSafeTarget::File {
                path: "/private/secret".into(),
            },
        },
    };
    let envelope = |blocks| HarnessEventEnvelope {
        at: 300,
        binding_generation: Some(1),
        event: HarnessEvent::ItemUpsertEvent(ItemUpsertEvent {
            blocks,
            canonical_key: "turn/turn-1/item/assistant-1".into(),
            kind: "item_upsert".into(),
            native_item_id: Some("assistant-1".into()),
            native_status: None,
            normalized_status: ItemUpsertEventNormalizedStatus::Succeeded,
            parent_canonical_key: None,
            recovered: None,
            revision: 1,
            semantic_type: "assistant.message".into(),
            title: None,
        }),
        event_id: "upsert:assistant-1:1".into(),
        exec_turn_id: Some("turn-1".into()),
        runtime: None,
        sequence: 2,
        session_id: Some("codex-1".into()),
    };

    let invalid = envelope(vec![text_block.clone(), invalid_reference]);
    assert!(store
        .append_harness_event("codex-1", &invalid, 300)
        .is_err());
    {
        let connection = store.connection.lock().unwrap();
        let items: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM conversation_item_identities \
                 WHERE conversation_id='codex-1' AND canonical_key='turn/turn-1/item/assistant-1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(items, 0, "a rejected block must roll back its owner item");
    }

    let source_block = HarnessContentBlockV1 {
        block_key: "source".into(),
        complete: true,
        content_model_version: 1,
        label: None,
        media_type: None,
        metadata: None,
        ordinal: 1,
        relation: Some("source".into()),
        revision: 1,
        semantic_type: "source.reference".into(),
        storage: HarnessContentBlockStorageV1::Reference {
            target: HarnessSafeTarget::File {
                path: "src/main.rs".into(),
            },
        },
    };
    let complete = envelope(vec![text_block.clone(), source_block]);
    store
        .append_harness_event("codex-1", &complete, 301)
        .unwrap();
    store
        .append_harness_event("codex-1", &envelope(vec![text_block]), 302)
        .unwrap();
    let extra_block = HarnessContentBlockV1 {
        block_key: "unexpected".into(),
        complete: true,
        content_model_version: 1,
        label: None,
        media_type: Some("text/plain".into()),
        metadata: None,
        ordinal: 2,
        relation: None,
        revision: 1,
        semantic_type: "tool.output".into(),
        storage: HarnessContentBlockStorageV1::InlineText {
            text: "must not be appended by same-revision replay".into(),
        },
    };
    store
        .append_harness_event(
            "codex-1",
            &envelope(vec![
                HarnessContentBlockV1 {
                    block_key: "text".into(),
                    complete: true,
                    content_model_version: 1,
                    label: None,
                    media_type: Some("text/plain".into()),
                    metadata: None,
                    ordinal: 0,
                    relation: None,
                    revision: 1,
                    semantic_type: "assistant.text".into(),
                    storage: HarnessContentBlockStorageV1::InlineText {
                        text: "Durable answer".into(),
                    },
                },
                extra_block,
            ]),
            303,
        )
        .unwrap();

    let connection = store.connection.lock().unwrap();
    let (items, blocks): (i64, i64) = connection
        .query_row(
            "SELECT \
               (SELECT COUNT(*) FROM conversation_item_identities \
                WHERE conversation_id='codex-1' AND canonical_key='turn/turn-1/item/assistant-1'), \
               (SELECT COUNT(*) FROM conversation_item_content_blocks AS block \
                JOIN conversation_item_identities AS identity \
                  ON identity.conversation_item_id=block.conversation_item_id \
                WHERE identity.canonical_key='turn/turn-1/item/assistant-1')",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(items, 1);
    assert_eq!(
        blocks, 2,
        "same-revision replay must neither delete nor append blocks"
    );
}

#[test]
fn a_native_event_cannot_advance_state_without_its_durable_item() {
    let store = store_with_binding();
    store
        .connection
        .lock()
        .unwrap()
        .execute_batch(
            "CREATE TRIGGER reject_harness_event BEFORE INSERT ON conversation_items \
             WHEN NEW.native_event_id IS NOT NULL BEGIN SELECT RAISE(ABORT, 'injected'); END;",
        )
        .unwrap();
    let event = HarnessEventEnvelope {
        at: 200,
        binding_generation: Some(1),
        event: HarnessEvent::PhaseChangedEvent(PhaseChangedEvent {
            kind: "phase_changed".into(),
            phase: SessionPhase::Working,
        }),
        event_id: "phase-working".into(),
        exec_turn_id: None,
        runtime: None,
        sequence: 1,
        session_id: Some("codex-1".into()),
    };

    assert!(store.append_harness_event("codex-1", &event, 200).is_err());

    let binding = store
        .conversation_binding("user-1", "codex-1")
        .unwrap()
        .unwrap();
    assert_eq!(
        binding.state,
        ConversationState::Ready.as_str(),
        "state and its durable event must commit or roll back together"
    );
    assert_eq!(binding.last_sequence, 0);
}

#[test]
fn begin_user_turn_rolls_back_item_and_turn_together() {
    let store = store_with_binding();
    store
        .connection
        .lock()
        .unwrap()
        .execute_batch(
            "CREATE TRIGGER reject_turn BEFORE INSERT ON conversation_turns \
             BEGIN SELECT RAISE(ABORT, 'injected'); END;",
        )
        .unwrap();

    let result = store.begin_user_turn(BeginUserTurn {
        item: user_message("user-atomic", "codex-1", "Keep this atomic"),
        turn: turn_for("turn-atomic", "user-atomic"),
    });

    assert!(result.is_err());
    let timeline = store
        .conversation_timeline("user-1", "codex-1", 0, 10)
        .unwrap();
    assert!(
        timeline.is_empty(),
        "a rejected turn must not leave its user item behind"
    );
}

#[test]
fn begin_user_turn_commits_pasted_attachment_with_its_item() {
    let store = store_with_binding();
    let sha256 = "a".repeat(64);
    let path = "/private/conversations/codex-1/pasted-text.txt";

    store
        .begin_user_turn_with_attachments(
            BeginUserTurn {
                item: user_message(
                    "user-pasted",
                    "codex-1",
                    "Attached 1 file:\nPasted text.txt",
                ),
                turn: turn_for("turn-pasted", "user-pasted"),
            },
            &[NewUserAttachment {
                id: "artifact-pasted",
                link_id: "link-pasted",
                sha256: &sha256,
                byte_count: 19,
                media_type: "text/plain",
                storage_path: path,
            }],
        )
        .unwrap();

    let connection = store.connection.lock().unwrap();
    let stored: (String, String, i64, String, String) = connection
        .query_row(
            "SELECT conversation_id,sha256,byte_count,media_type,storage_path \
             FROM artifact_objects WHERE id='artifact-pasted'",
            [],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                ))
            },
        )
        .unwrap();
    assert_eq!(
        stored,
        (
            "codex-1".into(),
            sha256,
            19,
            "text/plain".into(),
            path.into()
        )
    );
    let relation: String = connection
        .query_row(
            "SELECT relation FROM conversation_item_artifacts WHERE id='link-pasted' \
             AND conversation_item_id='user-pasted' AND artifact_id='artifact-pasted'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(relation, "attachment");
}

#[test]
fn turn_owned_event_uses_exact_exec_turn_id_instead_of_latest_open_turn() {
    let store = store_with_binding();
    for (item_id, turn_id, text) in [
        ("user-first", "turn-first", "First task"),
        ("user-second", "turn-second", "Second task"),
    ] {
        store
            .begin_user_turn(BeginUserTurn {
                item: user_message(item_id, "codex-1", text),
                turn: turn_for(turn_id, item_id),
            })
            .unwrap();
    }
    let event = HarnessEventEnvelope {
        at: 210,
        binding_generation: Some(1),
        event: HarnessEvent::MessageCompletedEvent(MessageCompletedEvent {
            item_id: "native-message-first".into(),
            kind: "message_completed".into(),
            text: "First answer".into(),
        }),
        event_id: "event-first-answer".into(),
        exec_turn_id: Some("turn-first".into()),
        runtime: None,
        sequence: 1,
        session_id: Some("codex-1".into()),
    };

    store.append_harness_event("codex-1", &event, 210).unwrap();

    let timeline = store
        .conversation_timeline("user-1", "codex-1", 0, 10)
        .unwrap();
    let assistant = timeline
        .iter()
        .find(|item| item.kind == "assistant_message")
        .expect("assistant event must be durable");
    assert_eq!(assistant.turn_id.as_deref(), Some("turn-first"));
}

#[test]
fn a_binding_cannot_be_created_in_another_users_thread() {
    let store = store_with_conversation();
    let mut other = binding("codex-1", "codex");
    other.user_id = "user-2";

    let error = store
        .create_conversation_binding(other)
        .expect_err("a conversation must not cross a user boundary");

    assert!(matches!(error, LedgerError::NotOwned), "got {error:?}");
}

#[test]
fn appends_are_numbered_from_one_without_gaps() {
    let store = store_with_binding();

    let first = store
        .append_item(user_message("item-1", "codex-1", "rename the writer"))
        .unwrap();
    let second = store
        .append_item(harness_event("item-2", "codex-1", "native-1", "on it"))
        .unwrap();

    assert_eq!(first.sequence(), 1);
    assert_eq!(second.sequence(), 2);
    let binding = store
        .conversation_binding("user-1", "codex-1")
        .unwrap()
        .unwrap();
    assert_eq!(
        binding.last_sequence, 2,
        "the conversation must track the sequence it handed out"
    );
}

/// The host re-delivers events after a restart. A second delivery of the same
/// native event must resolve to the item it already produced, keep its sequence,
/// and leave the counter alone.
#[test]
fn a_replayed_native_event_does_not_create_a_second_item() {
    let store = store_with_binding();
    let first = store
        .append_item(harness_event("item-1", "codex-1", "native-1", "on it"))
        .unwrap();

    let replay = store
        .append_item(harness_event("item-2", "codex-1", "native-1", "on it"))
        .unwrap();

    assert!(!first.is_duplicate());
    assert!(replay.is_duplicate(), "a replay must be recognised");
    assert_eq!(replay.sequence(), first.sequence());
    let timeline = store
        .conversation_timeline("user-1", "codex-1", 0, 100)
        .unwrap();
    assert_eq!(timeline.len(), 1, "a replay must not duplicate history");
    assert_eq!(timeline[0].id, "item-1");
    let binding = store
        .conversation_binding("user-1", "codex-1")
        .unwrap()
        .unwrap();
    assert_eq!(
        binding.last_sequence, 1,
        "a deduplicated append must not burn a sequence number"
    );
}

/// Ordering under contention. The sequence is allocated inside the same
/// `BEGIN IMMEDIATE` transaction that inserts, so interleaved writers cannot
/// produce a duplicate or a hole.
#[test]
fn concurrent_appends_produce_a_gapless_sequence_with_no_duplicates() {
    let store = Arc::new(store_with_binding());
    let writers = 4;
    let per_writer = 25;

    let handles: Vec<_> = (0..writers)
        .map(|writer| {
            let store = Arc::clone(&store);
            std::thread::spawn(move || {
                for index in 0..per_writer {
                    let id = format!("item-{writer}-{index}");
                    let text = format!("message {writer}/{index}");
                    store
                        .append_item(user_message(&id, "codex-1", &text))
                        .unwrap();
                }
            })
        })
        .collect();
    for handle in handles {
        handle.join().unwrap();
    }

    let timeline = store
        .conversation_timeline("user-1", "codex-1", 0, 1000)
        .unwrap();
    let sequences: Vec<i64> = timeline.iter().map(|item| item.sequence).collect();
    assert_eq!(
        sequences,
        (1..=(writers * per_writer) as i64).collect::<Vec<_>>(),
        "concurrent appends must yield a gapless, duplicate-free sequence"
    );
}

/// Crash replay. A transaction that never commits must leave the ledger exactly
/// as it was: no item, no advanced counter, no search row, no moved pointer.
#[test]
fn an_uncommitted_append_leaves_no_partial_item_or_advanced_sequence() {
    let store = store_with_binding();
    store
        .append_item(user_message("item-1", "codex-1", "first"))
        .unwrap();

    {
        let mut guard = store.connection.lock().unwrap();
        let transaction = guard
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .unwrap();
        transaction
            .execute(
                "INSERT INTO conversation_items( \
                   id, conversation_id, user_id, sequence, source, kind, content_origin, created_at \
                 ) VALUES('item-2','codex-1','user-1',2,'harness','assistant_message','harness_generated',1)",
                [],
            )
            .unwrap();
        transaction
            .execute(
                "UPDATE conversations SET last_sequence = 2 WHERE id = 'codex-1'",
                [],
            )
            .unwrap();
        // Dropped without commit: this is what a crash mid-append looks like.
    }

    let timeline = store
        .conversation_timeline("user-1", "codex-1", 0, 100)
        .unwrap();
    assert_eq!(timeline.len(), 1, "a rolled-back append must vanish");
    let binding = store
        .conversation_binding("user-1", "codex-1")
        .unwrap()
        .unwrap();
    assert_eq!(binding.last_sequence, 1);

    // And the ledger must still be writable, reusing the sequence that was
    // rolled back rather than skipping it.
    let next = store
        .append_item(harness_event("item-3", "codex-1", "native-1", "second"))
        .unwrap();
    assert_eq!(next.sequence(), 2);
}

#[test]
fn an_append_to_an_unknown_or_foreign_conversation_is_refused() {
    let store = store_with_binding();

    let unknown = store
        .append_item(user_message("item-1", "conversation-missing", "hello"))
        .expect_err("a stale session's event must not become history");
    assert!(
        matches!(unknown, LedgerError::UnknownConversation),
        "got {unknown:?}"
    );

    let mut foreign = user_message("item-2", "codex-1", "hello");
    foreign.user_id = "user-2";
    let error = store
        .append_item(foreign)
        .expect_err("an append must not cross a user boundary");
    assert!(matches!(error, LedgerError::NotOwned), "got {error:?}");
}

/// Oversize content is rejected, not truncated. Silent truncation would make the
/// stored hash describe something the user never saw.
#[test]
fn oversize_content_is_refused_so_the_caller_spills_to_an_artifact() {
    let store = store_with_binding();
    let huge = "x".repeat(MAX_TEXT_BYTES + 1);
    let huge_payload = "y".repeat(MAX_PAYLOAD_BYTES + 1);

    let text_error = store
        .append_item(user_message("item-1", "codex-1", &huge))
        .expect_err("oversize text must be refused");
    let mut payload_item = user_message("item-2", "codex-1", "ok");
    payload_item.payload_json = Some(&huge_payload);
    let payload_error = store
        .append_item(payload_item)
        .expect_err("oversize metadata must be refused");

    assert!(
        matches!(
            text_error,
            LedgerError::TooLarge {
                field: "text_content",
                ..
            }
        ),
        "got {text_error:?}"
    );
    assert!(
        matches!(
            payload_error,
            LedgerError::TooLarge {
                field: "payload_json",
                ..
            }
        ),
        "got {payload_error:?}"
    );
    assert_eq!(
        store
            .conversation_timeline("user-1", "codex-1", 0, 100)
            .unwrap()
            .len(),
        0,
        "a refused append must write nothing"
    );
}

/// A hash the user can verify later is what makes the record trustworthy for any
/// future approved consumer.
#[test]
fn every_item_with_content_stores_a_verifiable_content_hash() {
    let store = store_with_binding();
    store
        .append_item(user_message("item-1", "codex-1", "rename the writer"))
        .unwrap();

    let timeline = store
        .conversation_timeline("user-1", "codex-1", 0, 100)
        .unwrap();

    assert_eq!(
        timeline[0].content_sha256.as_deref(),
        Some(content_hash("rename the writer").as_str())
    );
}

#[test]
fn appending_history_moves_the_threads_restore_pointer_to_that_conversation() {
    let store = store_with_binding();
    store
        .create_conversation_binding(binding("pi-1", "pi"))
        .unwrap();

    store
        .append_item(user_message("item-1", "codex-1", "codex work"))
        .unwrap();
    let after_codex = store
        .thread_last_active_conversation("user-1", "thread-1")
        .unwrap()
        .unwrap();
    store
        .append_item(user_message("item-2", "pi-1", "pi work"))
        .unwrap();
    let after_pi = store
        .thread_last_active_conversation("user-1", "thread-1")
        .unwrap()
        .unwrap();

    assert_eq!(after_codex.id, "codex-1");
    assert_eq!(after_pi.id, "pi-1");
    assert_eq!(
        after_pi.harness_id, "pi",
        "the restored conversation keeps its own harness identity"
    );
}

#[test]
fn restoring_a_thread_uses_its_pointer_not_newest_conversation_order() {
    let store = store_with_binding();
    store
        .create_conversation_binding(binding("pi-1", "pi"))
        .unwrap();
    store
        .append_item(user_message("item-1", "codex-1", "codex work"))
        .unwrap();
    store
        .append_item(user_message("item-2", "pi-1", "pi work"))
        .unwrap();

    let restore = store
        .thread_last_active_restore("user-1", "thread-1", 1_000)
        .unwrap()
        .unwrap();

    assert_eq!(restore.binding.id, "pi-1");
    assert_eq!(restore.binding.harness_id, "pi");
    assert_eq!(restore.items.len(), 1);
    assert_eq!(restore.items[0].id, "item-2");
    assert_eq!(restore.items[0].text_content.as_deref(), Some("pi work"));
}

#[test]
fn a_failed_native_resume_leaves_the_persisted_transcript_readable() {
    let store = store_with_binding();
    store
        .append_item(user_message("item-1", "codex-1", "finish the migration"))
        .unwrap();
    store
        .set_conversation_state("user-1", "codex-1", ConversationState::Failed, 200)
        .unwrap();

    let restore = store
        .thread_last_active_restore("user-1", "thread-1", 1_000)
        .unwrap()
        .unwrap();

    assert_eq!(restore.binding.state, ConversationState::Failed.as_str());
    assert_eq!(restore.items.len(), 1);
    assert_eq!(
        restore.items[0].text_content.as_deref(),
        Some("finish the migration")
    );
}

/// A thread legitimately holds several conversations, including more than one for
/// the same harness. Nothing may collapse them.
#[test]
fn one_thread_holds_many_conversations_including_two_for_one_harness() {
    let store = store_with_conversation();
    for (id, harness) in [
        ("codex-1", "codex"),
        ("codex-2", "codex"),
        ("pi-1", "pi"),
        ("claude-1", "claude_code"),
    ] {
        store
            .create_conversation_binding(binding(id, harness))
            .unwrap();
    }

    let page = store
        .conversation_list_page("user-1", "thread-1", None, 50)
        .unwrap();

    let ids: Vec<&str> = page
        .items
        .iter()
        .map(|item| item.conversation_id.as_str())
        .collect();
    assert_eq!(
        ids.len(),
        5,
        "including the pre-existing legacy conversation"
    );
    for expected in ["codex-1", "codex-2", "pi-1", "claude-1", "conversation-1"] {
        assert!(ids.contains(&expected), "missing {expected} in {ids:?}");
    }
}

#[test]
fn a_turn_records_the_task_boundary_and_its_harness_and_model_provenance() {
    let store = store_with_binding();
    store
        .append_item(user_message("item-1", "codex-1", "fix the bridge"))
        .unwrap();

    let ordinal = store
        .begin_turn(NewTurn {
            id: "turn-1",
            conversation_id: "codex-1",
            user_item_id: "item-1",
            native_turn_id: Some("native-turn-1"),
            harness_id: "codex",
            model_id: Some("gpt-5-codex"),
            adapter_version: Some("codex-app-server/1.2.3"),
            now: 200,
        })
        .unwrap();
    store
        .complete_turn("turn-1", TurnTerminalState::Completed, 300)
        .unwrap();

    assert_eq!(ordinal, 1);
    let guard = store.connection.lock().unwrap();
    let (harness, model, terminal, item_turn): (String, String, String, String) = guard
        .query_row(
            "SELECT t.harness_id, t.model_id, t.terminal_state, i.turn_id \
             FROM conversation_turns AS t \
             JOIN conversation_items AS i ON i.id = t.user_item_id \
             WHERE t.id = 'turn-1'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .unwrap();
    assert_eq!(harness, "codex");
    assert_eq!(model, "gpt-5-codex");
    assert_eq!(terminal, "completed");
    assert_eq!(
        item_turn, "turn-1",
        "the user item must point back at the turn it opened"
    );
}

#[test]
fn a_replayed_turn_start_returns_the_existing_ordinal() {
    let store = store_with_binding();
    store
        .append_item(user_message("item-1", "codex-1", "fix the bridge"))
        .unwrap();
    let first = store
        .begin_turn(NewTurn {
            id: "turn-1",
            conversation_id: "codex-1",
            user_item_id: "item-1",
            native_turn_id: Some("native-turn-1"),
            harness_id: "codex",
            model_id: None,
            adapter_version: None,
            now: 200,
        })
        .unwrap();

    let replay = store
        .begin_turn(NewTurn {
            id: "turn-2",
            conversation_id: "codex-1",
            user_item_id: "item-1",
            native_turn_id: Some("native-turn-1"),
            harness_id: "codex",
            model_id: None,
            adapter_version: None,
            now: 201,
        })
        .unwrap();

    assert_eq!(replay, first);
    let turns: i64 = store
        .connection
        .lock()
        .unwrap()
        .query_row("SELECT COUNT(*) FROM conversation_turns", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(turns, 1, "a resumed session must not double-count a turn");
}

/// A turn's outcome is written once. A late duplicate completion, or an
/// interrupt arriving after a success, must not rewrite the record.
#[test]
fn a_terminal_turn_keeps_its_first_outcome() {
    let store = store_with_binding();
    store
        .append_item(user_message("item-1", "codex-1", "fix the bridge"))
        .unwrap();
    store.begin_turn(turn_for("turn-1", "item-1")).unwrap();
    store
        .complete_turn("turn-1", TurnTerminalState::Completed, 300)
        .unwrap();

    store
        .complete_turn("turn-1", TurnTerminalState::Failed, 400)
        .unwrap();

    let (terminal, completed_at): (String, i64) = store
        .connection
        .lock()
        .unwrap()
        .query_row(
            "SELECT terminal_state, completed_at FROM conversation_turns WHERE id='turn-1'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(terminal, "completed");
    assert_eq!(completed_at, 300);
}

#[test]
fn turn_evidence_links_a_task_to_its_patch_and_verification_outcome() {
    let store = store_with_binding();
    store
        .append_item(user_message("item-1", "codex-1", "fix the bridge"))
        .unwrap();
    store.begin_turn(turn_for("turn-1", "item-1")).unwrap();

    store
        .record_turn_evidence(NewTurnEvidence {
            id: "evidence-1",
            turn_id: "turn-1",
            thread_id: "thread-1",
            git_head_before: Some("aaaa111"),
            git_head_after: Some("bbbb222"),
            patch_artifact_id: None,
            verification_artifact_id: None,
            verification_kind: Some("cargo test"),
            verification_status: Some("passed"),
            outcome_source: "local_check",
            now: 400,
        })
        .unwrap();

    let (before, after, status): (String, String, String) = store
        .connection
        .lock()
        .unwrap()
        .query_row(
            "SELECT git_head_before, git_head_after, verification_status \
             FROM turn_execution_evidence WHERE turn_id='turn-1'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!((before.as_str(), after.as_str()), ("aaaa111", "bbbb222"));
    assert_eq!(status, "passed");
}

#[test]
fn search_finds_message_text_written_through_the_writer() {
    let store = store_with_binding();
    store
        .append_item(user_message(
            "item-1",
            "codex-1",
            "rename the ledger writer",
        ))
        .unwrap();
    let mut activity = user_message("item-2", "codex-1", "ran the ledger tests");
    activity.kind = ItemKind::Activity;
    store.append_item(activity).unwrap();

    let hits = store
        .search_conversation_items("user-1", "ledger", 10)
        .unwrap();

    let ids: Vec<&str> = hits.iter().map(|item| item.id.as_str()).collect();
    assert_eq!(
        ids,
        vec!["item-1"],
        "search must cover messages only, and must be maintained by the writer"
    );
}

#[test]
fn search_never_returns_another_users_history() {
    let store = store_with_binding();
    store
        .append_item(user_message("item-1", "codex-1", "secret ledger plan"))
        .unwrap();

    let hits = store
        .search_conversation_items("user-2", "ledger", 10)
        .unwrap();

    assert!(
        hits.is_empty(),
        "search must be scoped to the signed-in user"
    );
}

/// `ItemKind::is_searchable` and the `conversation_search_source` view are two
/// statements of one rule. If they drift, search silently indexes the wrong set.
#[test]
fn search_visibility_matches_the_content_view() {
    let store = store_with_binding();
    let view_sql: String = store
        .connection
        .lock()
        .unwrap()
        .query_row(
            "SELECT sql FROM sqlite_master WHERE name='conversation_search_source'",
            [],
            |row| row.get(0),
        )
        .unwrap();

    let all_kinds = [
        ItemKind::UserMessage,
        ItemKind::AssistantMessage,
        ItemKind::Activity,
        ItemKind::ApprovalRequest,
        ItemKind::ApprovalResponse,
        ItemKind::Question,
        ItemKind::Command,
        ItemKind::Usage,
        ItemKind::State,
        ItemKind::Error,
        ItemKind::Summary,
        ItemKind::ArtifactRef,
    ];
    for kind in all_kinds {
        let quoted = format!("'{}'", kind.as_str());
        assert_eq!(
            kind.is_searchable(),
            view_sql.contains(&quoted),
            "kind {} disagrees with the search view",
            kind.as_str()
        );
    }
}

#[test]
fn a_timeline_read_can_resume_from_the_last_sequence_the_ui_already_has() {
    let store = store_with_binding();
    for index in 1..=5 {
        let id = format!("item-{index}");
        let text = format!("message {index}");
        store
            .append_item(user_message(&id, "codex-1", &text))
            .unwrap();
    }

    let tail = store
        .conversation_timeline("user-1", "codex-1", 3, 100)
        .unwrap();

    assert_eq!(
        tail.iter().map(|item| item.sequence).collect::<Vec<_>>(),
        vec![4, 5]
    );
}

#[test]
fn current_item_upsert_is_idempotent_and_revision_monotonic() {
    let store = store_with_open_turn();

    let inserted = store
        .upsert_current_item(current_item(
            "assistant-1",
            "turn/turn-1/message/native-1",
            1,
            "Working on it",
        ))
        .unwrap();
    let duplicate = store
        .upsert_current_item(current_item(
            "replayed-id-is-ignored",
            "turn/turn-1/message/native-1",
            1,
            "Working on it",
        ))
        .unwrap();
    let stale = store
        .upsert_current_item(current_item(
            "assistant-1",
            "turn/turn-1/message/native-1",
            0,
            "Old partial text",
        ))
        .unwrap();
    let updated = store
        .upsert_current_item(current_item(
            "assistant-1",
            "turn/turn-1/message/native-1",
            2,
            "Finished response",
        ))
        .unwrap();

    assert!(matches!(
        inserted,
        UpsertResult::Inserted { sequence: 2, .. }
    ));
    assert!(matches!(
        duplicate,
        UpsertResult::Duplicate { sequence: 2, .. }
    ));
    assert!(matches!(stale, UpsertResult::Stale { sequence: 2, .. }));
    assert!(matches!(updated, UpsertResult::Updated { sequence: 2, .. }));

    let connection = store.connection.lock().unwrap();
    let (count, sequence, revision, text): (i64, i64, i64, String) = connection
        .query_row(
            "SELECT COUNT(*), MIN(sequence), MAX(revision), MAX(text_content) \
             FROM conversation_items WHERE id='assistant-1'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .unwrap();
    assert_eq!(count, 1);
    assert_eq!(sequence, 2, "updates must preserve canonical order");
    assert_eq!(revision, 2);
    assert_eq!(text, "Finished response");
}

#[test]
#[ignore = "performance gate must run alone; parallel fsync tests invalidate wall-clock p99"]
fn calibrated_current_item_transaction_p99_stays_within_five_milliseconds() {
    const SAMPLES: i64 = 1_000;
    const BUDGET: Duration = Duration::from_millis(5);
    let store = store_with_open_turn();
    let mut durations = Vec::with_capacity(SAMPLES as usize);

    for revision in 1..=SAMPLES {
        let text = format!("bounded status {revision}");
        let started = Instant::now();
        store
            .upsert_current_item(current_item(
                "assistant-1",
                "turn/turn-1/message/native-1",
                revision,
                &text,
            ))
            .unwrap();
        durations.push(started.elapsed());
    }

    durations.sort_unstable();
    let p99 = durations[(durations.len() * 99).div_ceil(100) - 1];
    eprintln!("calibrated current-item transaction p99: {p99:?}");
    assert!(
        p99 <= BUDGET,
        "current-item transaction p99 {p99:?} exceeded {BUDGET:?}"
    );
}

#[test]
fn same_revision_conflict_keeps_current_body_and_marks_turn_incomplete() {
    let store = store_with_open_turn();
    store
        .upsert_current_item(current_item(
            "assistant-1",
            "turn/turn-1/message/native-1",
            1,
            "Committed response",
        ))
        .unwrap();

    let outcome = store
        .upsert_current_item(current_item(
            "conflicting-id",
            "turn/turn-1/message/native-1",
            1,
            "Conflicting response that must not be stored",
        ))
        .unwrap();

    assert!(matches!(
        outcome,
        UpsertResult::ConflictKeptCurrent { sequence: 2, .. }
    ));
    let connection = store.connection.lock().unwrap();
    let (text, integrity, code): (String, String, String) = connection
        .query_row(
            "SELECT item.text_content, turn.integrity_state, turn.integrity_code \
             FROM conversation_items AS item \
             JOIN conversation_turns AS turn ON turn.id=item.turn_id \
             WHERE item.id='assistant-1'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(text, "Committed response");
    assert_eq!(integrity, "incomplete");
    assert_eq!(code, "canonical_key_conflict");
}

#[test]
fn semantic_json_key_order_does_not_create_a_false_conflict() {
    let store = store_with_open_turn();
    let mut first = current_item("tool-1", "turn/turn-1/tool/native-1", 1, "Tool complete");
    first.kind = ItemKind::Activity;
    first.semantic_type = "tool_call";
    first.payload_json = Some(r#"{"status":"ok","counts":{"read":2,"written":1}}"#);
    store.upsert_current_item(first).unwrap();

    let mut replay = current_item(
        "different-replay-id",
        "turn/turn-1/tool/native-1",
        1,
        "Tool complete",
    );
    replay.kind = ItemKind::Activity;
    replay.semantic_type = "tool_call";
    replay.payload_json = Some(r#"{"counts":{"written":1,"read":2},"status":"ok"}"#);

    let outcome = store.upsert_current_item(replay).unwrap();

    assert!(matches!(outcome, UpsertResult::Duplicate { .. }));
    let integrity: Option<String> = store
        .connection
        .lock()
        .unwrap()
        .query_row(
            "SELECT integrity_state FROM conversation_turns WHERE id='turn-1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(integrity, None);
}

#[test]
fn higher_revision_replaces_the_search_projection_atomically() {
    let store = store_with_open_turn();
    store
        .upsert_current_item(current_item(
            "assistant-1",
            "turn/turn-1/message/native-1",
            1,
            "obsolete phrase",
        ))
        .unwrap();
    store
        .upsert_current_item(current_item(
            "assistant-1",
            "turn/turn-1/message/native-1",
            2,
            "replacement phrase",
        ))
        .unwrap();

    assert!(store
        .search_conversation_items("user-1", "obsolete", 10)
        .unwrap()
        .is_empty());
    let replacement = store
        .search_conversation_items("user-1", "replacement", 10)
        .unwrap();
    assert_eq!(replacement.len(), 1);
    assert_eq!(replacement[0].id, "assistant-1");
}

#[test]
fn current_item_and_canonical_identity_commit_or_roll_back_together() {
    let store = store_with_open_turn();
    store
        .connection
        .lock()
        .unwrap()
        .execute_batch(
            "CREATE TRIGGER reject_canonical_identity \
             BEFORE INSERT ON conversation_item_identities \
             BEGIN SELECT RAISE(ABORT, 'injected'); END;",
        )
        .unwrap();

    let result = store.upsert_current_item(current_item(
        "assistant-1",
        "turn/turn-1/message/native-1",
        1,
        "Must roll back",
    ));

    assert!(result.is_err());
    let connection = store.connection.lock().unwrap();
    let item_count: i64 = connection
        .query_row(
            "SELECT COUNT(*) FROM conversation_items WHERE id='assistant-1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    let last_sequence: i64 = connection
        .query_row(
            "SELECT last_sequence FROM conversations WHERE id='codex-1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(item_count, 0);
    assert_eq!(
        last_sequence, 1,
        "a rolled-back insert must not burn a sequence"
    );
}

#[test]
fn timeline_pages_backward_without_reordering_or_counting_revisions() {
    let store = store_with_open_turn();
    for revision in 1..=3 {
        store
            .upsert_current_item(current_item(
                "assistant-1",
                "turn/turn-1/message/native-1",
                revision,
                &format!("revision {revision}"),
            ))
            .unwrap();
    }
    for index in 2..=5 {
        let id = format!("item-{index}");
        let key = format!("turn/turn-1/message/native-{index}");
        store
            .upsert_current_item(current_item(&id, &key, 1, &format!("message {index}")))
            .unwrap();
    }

    let page = store
        .conversation_timeline_before("user-1", "codex-1", Some(6), 3)
        .unwrap();

    assert_eq!(
        page.iter().map(|item| item.sequence).collect::<Vec<_>>(),
        vec![3, 4, 5]
    );
    assert_eq!(
        page.iter().filter(|item| item.id == "assistant-1").count(),
        0,
        "revisions update one logical row and never consume pagination slots"
    );
}

#[test]
fn tool_payload_is_contained_to_its_authoritative_local_row() {
    const SENTINEL: &str = "exec-private-tool-payload-7a6301";
    let store = store_with_open_turn();
    let mut mutation = current_item(
        "tool-1",
        "turn/turn-1/tool/native-1",
        1,
        "Read repository metadata",
    );
    mutation.kind = ItemKind::Activity;
    mutation.semantic_type = "tool_call";
    let payload = format!(r#"{{"detail":"{SENTINEL}"}}"#);
    mutation.payload_json = Some(&payload);
    store
        .enable_repository_sharing("user-1", "repository-1", 299)
        .unwrap();
    store.upsert_current_item(mutation).unwrap();

    let connection = store.connection.lock().unwrap();
    let stored: String = connection
        .query_row(
            "SELECT payload_json FROM conversation_items WHERE id='tool-1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    let search_leaks: i64 = connection
        .query_row(
            "SELECT COUNT(*) FROM conversation_search_fts WHERE text_content LIKE '%' || ?1 || '%'",
            [SENTINEL],
            |row| row.get(0),
        )
        .unwrap();
    let outbox_leaks: i64 = connection
        .query_row(
            "SELECT COUNT(*) FROM cloud_collection_outbox WHERE payload_json LIKE '%' || ?1 || '%'",
            [SENTINEL],
            |row| row.get(0),
        )
        .unwrap();
    let usage_leaks: i64 = connection
        .query_row(
            "SELECT COUNT(*) FROM usage_events \
             WHERE provider LIKE '%' || ?1 || '%' \
                OR model_requested LIKE '%' || ?1 || '%' \
                OR model_resolved LIKE '%' || ?1 || '%'",
            [SENTINEL],
            |row| row.get(0),
        )
        .unwrap();

    assert!(stored.contains(SENTINEL));
    assert_eq!(search_leaks, 0);
    assert_eq!(outbox_leaks, 0);
    assert_eq!(usage_leaks, 0);
}

fn unknown_block<'a>(
    id: &'a str,
    revision: i64,
    storage: ContentBlockStorage<'a>,
) -> ContentBlockMutation<'a> {
    ContentBlockMutation {
        id,
        user_id: "user-1",
        conversation_item_id: "tool-1",
        block_key: "vendor-diagram",
        ordinal: 0,
        content_model_version: 1,
        semantic_type: "diagram.v2",
        relation: Some("vendor.output.diagram"),
        label: Some("Diagram source"),
        media_type: Some("text/vnd.diagram"),
        revision,
        storage,
        metadata_json: Some(r#"{"renderer":"vendor-native","pages":2}"#),
        complete: true,
        now: 400 + revision,
    }
}

fn store_with_tool_item() -> Store {
    let store = store_with_open_turn();
    let mut item = current_item("tool-1", "turn/turn-1/tool/native-1", 1, "Generate diagram");
    item.kind = ItemKind::Activity;
    item.semantic_type = "tool_call";
    store.upsert_current_item(item).unwrap();
    store
}

#[test]
fn unknown_semantic_type_and_relation_round_trip_without_schema_knowledge() {
    let store = store_with_tool_item();

    let outcome = store
        .upsert_content_block(unknown_block(
            "block-1",
            1,
            ContentBlockStorage::InlineText("graph TD; A-->B"),
        ))
        .unwrap();

    assert!(matches!(outcome, BlockUpsertResult::Inserted));
    let timeline = store
        .conversation_timeline("user-1", "codex-1", 0, 10)
        .unwrap();
    let block = &timeline
        .iter()
        .find(|item| item.id == "tool-1")
        .unwrap()
        .content_blocks[0];
    assert_eq!(block.semantic_type, "diagram.v2");
    assert_eq!(block.relation.as_deref(), Some("vendor.output.diagram"));
    assert_eq!(block.label.as_deref(), Some("Diagram source"));
    assert_eq!(
        block.storage,
        LedgerContentBlockStorage::InlineText {
            text: "graph TD; A-->B".into()
        }
    );
}

#[test]
fn content_block_revisions_replace_one_current_row_and_detect_conflicts() {
    let store = store_with_tool_item();
    store
        .upsert_content_block(unknown_block(
            "block-1",
            1,
            ContentBlockStorage::InlineText("partial"),
        ))
        .unwrap();
    let duplicate = store
        .upsert_content_block(unknown_block(
            "replay-id",
            1,
            ContentBlockStorage::InlineText("partial"),
        ))
        .unwrap();
    let stale = store
        .upsert_content_block(unknown_block(
            "block-1",
            0,
            ContentBlockStorage::InlineText("older"),
        ))
        .unwrap();
    let conflict = store
        .upsert_content_block(unknown_block(
            "conflict-id",
            1,
            ContentBlockStorage::InlineText("different"),
        ))
        .unwrap();
    let mut moved = unknown_block("moved-id", 1, ContentBlockStorage::InlineText("partial"));
    moved.ordinal = 1;
    let ordinal_conflict = store.upsert_content_block(moved).unwrap();
    let updated = store
        .upsert_content_block(unknown_block(
            "block-1",
            2,
            ContentBlockStorage::InlineText("complete"),
        ))
        .unwrap();

    assert_eq!(duplicate, BlockUpsertResult::Duplicate);
    assert_eq!(stale, BlockUpsertResult::Stale);
    assert_eq!(conflict, BlockUpsertResult::ConflictKeptCurrent);
    assert_eq!(ordinal_conflict, BlockUpsertResult::ConflictKeptCurrent);
    assert_eq!(updated, BlockUpsertResult::Updated);
    let connection = store.connection.lock().unwrap();
    let (count, revision, text): (i64, i64, String) = connection
        .query_row(
            "SELECT COUNT(*),MAX(revision),MAX(inline_text) \
             FROM conversation_item_content_blocks WHERE conversation_item_id='tool-1'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!((count, revision, text.as_str()), (1, 2, "complete"));
}

#[test]
fn timeline_caps_content_blocks_per_item_and_reports_omitted_blocks() {
    let store = store_with_tool_item();
    for ordinal in 0..65 {
        let id = format!("block-{ordinal}");
        let block_key = format!("output-{ordinal}");
        store
            .upsert_content_block(ContentBlockMutation {
                id: &id,
                user_id: "user-1",
                conversation_item_id: "tool-1",
                block_key: &block_key,
                ordinal,
                content_model_version: 1,
                semantic_type: "tool.output",
                relation: Some("output"),
                label: None,
                media_type: Some("text/plain"),
                revision: 1,
                storage: ContentBlockStorage::InlineText("bounded"),
                metadata_json: None,
                complete: true,
                now: 500 + ordinal,
            })
            .unwrap();
    }

    let timeline = store
        .conversation_timeline("user-1", "codex-1", 0, 10)
        .unwrap();
    let item = timeline.iter().find(|item| item.id == "tool-1").unwrap();
    assert_eq!(item.content_blocks.len(), 64);
    assert!(item.content_blocks_truncated);
    let (remaining, has_more) = store
        .content_blocks_page("user-1", "tool-1", 63, 64)
        .unwrap();
    assert_eq!(remaining.len(), 1);
    assert_eq!(remaining[0].ordinal, 64);
    assert!(!has_more);
    assert!(store
        .content_blocks_page("user-2", "tool-1", -1, 64)
        .unwrap()
        .0
        .is_empty());
}

#[test]
fn unsafe_reference_targets_are_rejected_before_persistence() {
    let store = store_with_tool_item();
    let traversal = store.upsert_content_block(unknown_block(
        "block-file",
        1,
        ContentBlockStorage::Reference(SafeTarget::File {
            path: "../outside".into(),
        }),
    ));
    let credentialed_url = store.upsert_content_block(unknown_block(
        "block-url",
        1,
        ContentBlockStorage::Reference(SafeTarget::Url {
            url: "https://user@example.com/output?token=secret".into(),
        }),
    ));

    assert!(matches!(traversal, Err(LedgerError::InvalidEvent(_))));
    assert!(matches!(
        credentialed_url,
        Err(LedgerError::InvalidEvent(_))
    ));
    let count: i64 = store
        .connection
        .lock()
        .unwrap()
        .query_row(
            "SELECT COUNT(*) FROM conversation_item_content_blocks",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(count, 0);
}

#[test]
fn unknown_inline_block_payload_stays_out_of_secondary_systems() {
    const SENTINEL: &str = "exec-private-inline-block-041ec2";
    let store = store_with_tool_item();
    store
        .enable_repository_sharing("user-1", "repository-1", 399)
        .unwrap();
    store
        .upsert_content_block(unknown_block(
            "block-1",
            1,
            ContentBlockStorage::InlineText(SENTINEL),
        ))
        .unwrap();

    let connection = store.connection.lock().unwrap();
    let search_leaks: i64 = connection
        .query_row(
            "SELECT COUNT(*) FROM conversation_search_fts WHERE text_content LIKE '%' || ?1 || '%'",
            [SENTINEL],
            |row| row.get(0),
        )
        .unwrap();
    let outbox_leaks: i64 = connection
        .query_row(
            "SELECT COUNT(*) FROM cloud_collection_outbox WHERE payload_json LIKE '%' || ?1 || '%'",
            [SENTINEL],
            |row| row.get(0),
        )
        .unwrap();
    let usage_leaks: i64 = connection
        .query_row(
            "SELECT COUNT(*) FROM usage_events \
             WHERE provider LIKE '%' || ?1 || '%' \
                OR model_requested LIKE '%' || ?1 || '%' \
                OR model_resolved LIKE '%' || ?1 || '%'",
            [SENTINEL],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(search_leaks, 0);
    assert_eq!(outbox_leaks, 0);
    assert_eq!(usage_leaks, 0);
}

fn set_turn_contract(store: &Store, contract: &str) {
    store
        .connection
        .lock()
        .unwrap()
        .execute(
            "UPDATE conversation_turns SET terminal_assistant_contract=?1 WHERE id='turn-1'",
            [contract],
        )
        .unwrap();
}

fn settle_completed(store: &Store) {
    store
        .settle_turn(TurnSettlement {
            turn_id: "turn-1",
            terminal_source_key: "terminal-1",
            terminal_state: TurnTerminalState::Completed,
            now: 500,
        })
        .unwrap();
}

/// Append one still-running activity item (e.g. a native sub-agent tool call
/// that the vendor never reports finishing) into the open turn.
fn append_working_activity(store: &Store, item: &str, semantic_type: &str) {
    let envelope = HarnessEventEnvelope {
        at: 300,
        binding_generation: Some(1),
        event: HarnessEvent::ItemUpsertEvent(ItemUpsertEvent {
            blocks: vec![HarnessContentBlockV1 {
                block_key: "tool".into(),
                complete: false,
                content_model_version: 1,
                label: Some("Tool".into()),
                media_type: None,
                metadata: None,
                ordinal: 0,
                relation: None,
                revision: 0,
                semantic_type: "tool.identity".into(),
                storage: HarnessContentBlockStorageV1::InlineJson {
                    value: serde_json::json!({ "tool": "spawnAgent", "server": null }),
                },
            }],
            canonical_key: format!("turn/turn-1/item/{item}"),
            kind: "item_upsert".into(),
            native_item_id: Some(item.to_string()),
            native_status: Some("inProgress".into()),
            normalized_status: ItemUpsertEventNormalizedStatus::Working,
            parent_canonical_key: None,
            recovered: None,
            revision: 0,
            semantic_type: semantic_type.to_string(),
            title: Some("Performed collab agent tool call".into()),
        }),
        event_id: format!("upsert:{item}:0"),
        exec_turn_id: Some("turn-1".into()),
        runtime: None,
        sequence: 2,
        session_id: Some("codex-1".into()),
    };
    store
        .append_harness_event("codex-1", &envelope, 300)
        .unwrap();
}

fn item_status(store: &Store, semantic_type: &str) -> (Option<String>, Option<String>) {
    let connection = store.connection.lock().unwrap();
    connection
        .query_row(
            "SELECT normalized_status, json_extract(payload_json, '$.status') \
             FROM conversation_items WHERE conversation_id='codex-1' AND semantic_type=?1",
            [semantic_type],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap()
}

#[test]
fn settling_a_turn_forces_every_working_item_to_a_terminal_status() {
    // A hung native sub-agent tool call leaves an activity item stuck at
    // "working". When the turn ends for any reason the transcript must never
    // keep spinning: the item inherits a terminal status that matches how the
    // turn ended, in both the column and the payload the UI reads.
    for (terminal, expected) in [
        (TurnTerminalState::Failed, "failed"),
        (TurnTerminalState::Cancelled, "cancelled"),
        (TurnTerminalState::Interrupted, "cancelled"),
        (TurnTerminalState::Completed, "succeeded"),
    ] {
        let store = store_with_open_turn();
        append_working_activity(&store, "item-spawn-1", "codex.collabAgentToolCall");
        assert_eq!(
            item_status(&store, "codex.collabAgentToolCall"),
            (Some("working".into()), Some("working".into())),
            "precondition: the item starts working",
        );

        store
            .settle_turn(TurnSettlement {
                turn_id: "turn-1",
                terminal_source_key: "terminal-1",
                terminal_state: terminal,
                now: 500,
            })
            .unwrap();

        assert_eq!(
            item_status(&store, "codex.collabAgentToolCall"),
            (Some(expected.into()), Some(expected.into())),
            "a {terminal:?} turn must leave no working item behind",
        );
    }
}

#[test]
fn terminal_output_contracts_derive_empty_dispositions() {
    for (contract, expected) in [
        ("required", OutputDisposition::Missing),
        ("optional", OutputDisposition::UnverifiedEmpty),
        ("not_applicable", OutputDisposition::IntentionallyEmpty),
    ] {
        let store = store_with_open_turn();
        set_turn_contract(&store, contract);
        settle_completed(&store);
        assert_eq!(
            store.turn_output_disposition("turn-1").unwrap(),
            Some(expected)
        );
    }
}

#[test]
fn incomplete_descendant_content_dominates_complete_assistant_output() {
    let store = store_with_open_turn();
    set_turn_contract(&store, "required");
    store
        .upsert_current_item(current_item(
            "assistant-1",
            "assistant:1",
            1,
            "Complete answer",
        ))
        .unwrap();
    store
        .upsert_content_block(ContentBlockMutation {
            id: "assistant-block-1",
            user_id: "user-1",
            conversation_item_id: "assistant-1",
            block_key: "body",
            ordinal: 0,
            content_model_version: 1,
            semantic_type: "assistant.text",
            relation: None,
            label: None,
            media_type: Some("text/plain"),
            revision: 1,
            storage: ContentBlockStorage::InlineText("truncated"),
            metadata_json: None,
            complete: false,
            now: 450,
        })
        .unwrap();
    settle_completed(&store);

    assert_eq!(
        store.turn_output_disposition("turn-1").unwrap(),
        Some(OutputDisposition::Partial)
    );
}

#[test]
fn recovered_and_late_assistant_mutations_recompute_without_reopening_execution() {
    let store = store_with_open_turn();
    set_turn_contract(&store, "required");
    settle_completed(&store);
    assert_eq!(
        store.turn_output_disposition("turn-1").unwrap(),
        Some(OutputDisposition::Missing)
    );

    let mut recovered = current_item(
        "assistant-recovered",
        "assistant:recovered",
        1,
        "Recovered answer",
    );
    recovered.recovered = true;
    store.upsert_current_item(recovered).unwrap();

    let connection = store.connection.lock().unwrap();
    let (terminal_state, disposition, post_settlement): (String, String, i64) = connection
        .query_row(
            "SELECT turn.terminal_state,turn.output_disposition,item.post_settlement \
             FROM conversation_turns AS turn \
             JOIN conversation_items AS item ON item.turn_id=turn.id \
             WHERE turn.id='turn-1' AND item.id='assistant-recovered'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(terminal_state, "completed");
    assert_eq!(disposition, "recovered");
    assert_eq!(post_settlement, 1);
}

#[test]
fn legacy_terminal_then_trailing_message_is_marked_and_replaces_missing_truth() {
    let store = store_with_open_turn();
    let terminal = HarnessEventEnvelope {
        event_id: "terminal-event".into(),
        session_id: Some("codex-1".into()),
        binding_generation: Some(1),
        exec_turn_id: Some("turn-1".into()),
        runtime: None,
        sequence: 1,
        at: 500,
        event: HarnessEvent::TurnEvent(crate::harness_host::protocol::TurnEvent {
            kind: "turn".into(),
            native_turn_id: "native-turn-1".into(),
            status: crate::harness_host::protocol::TurnEventStatus::Completed,
        }),
    };
    store
        .append_harness_event("codex-1", &terminal, 500)
        .unwrap();
    assert_eq!(
        store.turn_output_disposition("turn-1").unwrap(),
        Some(OutputDisposition::Missing)
    );

    let trailing = HarnessEventEnvelope {
        event_id: "assistant-late".into(),
        session_id: Some("codex-1".into()),
        binding_generation: Some(1),
        exec_turn_id: Some("turn-1".into()),
        runtime: None,
        sequence: 2,
        at: 501,
        event: HarnessEvent::MessageCompletedEvent(MessageCompletedEvent {
            kind: "message_completed".into(),
            item_id: "native-message-1".into(),
            text: "The durable answer".into(),
        }),
    };
    store
        .append_harness_event("codex-1", &trailing, 501)
        .unwrap();

    let connection = store.connection.lock().unwrap();
    let (terminal_state, disposition, post_settlement): (String, String, i64) = connection
        .query_row(
            "SELECT turn.terminal_state,turn.output_disposition,item.post_settlement \
             FROM conversation_turns AS turn \
             JOIN conversation_items AS item ON item.turn_id=turn.id \
             WHERE turn.id='turn-1' AND item.native_event_id='assistant-late'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(terminal_state, "completed");
    assert_eq!(disposition, "present");
    assert_eq!(post_settlement, 1);
}

#[test]
fn terminal_source_is_idempotent_but_cannot_rewrite_execution_outcome() {
    let store = store_with_open_turn();
    settle_completed(&store);
    settle_completed(&store);

    let rewrite = store.settle_turn(TurnSettlement {
        turn_id: "turn-1",
        terminal_source_key: "terminal-2",
        terminal_state: TurnTerminalState::Failed,
        now: 600,
    });
    assert!(matches!(rewrite, Err(LedgerError::InvalidEvent(_))));
    let terminal_state: String = store
        .connection
        .lock()
        .unwrap()
        .query_row(
            "SELECT terminal_state FROM conversation_turns WHERE id='turn-1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(terminal_state, "completed");
}

#[test]
fn native_reconciliation_is_v2_only_and_has_an_explicit_lifecycle() {
    let store = store_with_open_turn();
    let plan = store
        .begin_native_reconciliation("user-1", "codex-1", "turn-1")
        .unwrap();
    assert_eq!(plan.mode, "full");
    let catching_up: String = store
        .connection
        .lock()
        .unwrap()
        .query_row(
            "SELECT lifecycle_state FROM conversation_turns WHERE id='turn-1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(catching_up, "catching_up");
    let duplicate = store.begin_native_reconciliation("user-1", "codex-1", "turn-1");
    assert!(matches!(duplicate, Err(LedgerError::InvalidEvent(_))));

    store.finish_native_reconciliation("turn-1", false).unwrap();
    let (lifecycle, integrity, integrity_code): (String, String, Option<String>) = store
        .connection
        .lock()
        .unwrap()
        .query_row(
            "SELECT lifecycle_state,integrity_state,integrity_code FROM conversation_turns WHERE id='turn-1'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(lifecycle, "failed");
    assert_eq!(integrity, "incomplete");
    assert_eq!(
        integrity_code.as_deref(),
        Some("native_reconciliation_failed")
    );

    let repeated = store.begin_native_reconciliation("user-1", "codex-1", "turn-1");
    assert!(matches!(repeated, Err(LedgerError::InvalidEvent(_))));

    store
        .connection
        .lock()
        .unwrap()
        .execute(
            "UPDATE conversation_turns SET terminal_assistant_contract=NULL,lifecycle_state='working' \
             WHERE id='turn-1'",
            [],
        )
        .unwrap();
    let legacy = store.begin_native_reconciliation("user-1", "codex-1", "turn-1");
    assert!(matches!(legacy, Err(LedgerError::InvalidEvent(_))));
}

#[test]
fn native_reconciliation_succeeded_settles_terminal_state_and_lifecycle() {
    let store = store_with_open_turn();
    store
        .begin_native_reconciliation("user-1", "codex-1", "turn-1")
        .unwrap();

    store.finish_native_reconciliation("turn-1", true).unwrap();

    let (lifecycle, terminal_state): (String, Option<String>) = store
        .connection
        .lock()
        .unwrap()
        .query_row(
            "SELECT lifecycle_state, terminal_state FROM conversation_turns WHERE id='turn-1'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();

    assert_eq!(
        terminal_state.as_deref(),
        Some("completed"),
        "reconciled turn must have terminal_state populated as completed"
    );
    assert_eq!(
        lifecycle, "settled",
        "reconciled turn with no open ingests must settle rather than hang in finalizing"
    );
}

// --- conversation browsing projection ----------------------------------------
//
// Feature: `planning/features/2026-08-13-conversation-history-and-agent-handoff.md` (T2).

use crate::store::conversations::{ConversationListActivity, HarnessDisplayLabel};

fn touch(store: &Store, conversation_id: &str, updated_at: i64) {
    store
        .connection
        .lock()
        .unwrap()
        .execute(
            "UPDATE conversations SET updated_at=?1 WHERE id=?2",
            params![updated_at, conversation_id],
        )
        .unwrap();
}

#[test]
fn the_first_committed_task_names_the_conversation_without_overwriting_a_chosen_title() {
    let store = store_with_binding();
    store
        .begin_user_turn(BeginUserTurn {
            item: user_message("user-message-1", "codex-1", "  Prepare\nthe migration  "),
            turn: turn_for("turn-1", "user-message-1"),
        })
        .unwrap();

    let title = |id: &str| -> String {
        store
            .connection
            .lock()
            .unwrap()
            .query_row(
                "SELECT title FROM conversations WHERE id=?1",
                params![id],
                |row| row.get(0),
            )
            .unwrap()
    };
    assert_eq!(title("codex-1"), "Prepare the migration");

    // A later task never renames a conversation the person is already using.
    store
        .begin_user_turn(BeginUserTurn {
            item: user_message("user-message-2", "codex-1", "Now run the tests"),
            turn: NewTurn {
                id: "turn-2",
                user_item_id: "user-message-2",
                ..turn_for("turn-2", "user-message-2")
            },
        })
        .unwrap();
    assert_eq!(title("codex-1"), "Prepare the migration");

    // A title the person or the coding agent chose is authoritative.
    store
        .connection
        .lock()
        .unwrap()
        .execute(
            "UPDATE conversations SET title='Chosen name',title_source='user' WHERE id='conversation-1'",
            [],
        )
        .unwrap();
    store
        .begin_user_turn(BeginUserTurn {
            item: user_message("user-message-3", "conversation-1", "Derived from this task"),
            turn: NewTurn {
                id: "turn-3",
                conversation_id: "conversation-1",
                user_item_id: "user-message-3",
                ..turn_for("turn-3", "user-message-3")
            },
        })
        .unwrap();
    assert_eq!(title("conversation-1"), "Chosen name");
}

#[test]
fn a_person_chosen_title_does_not_reorder_the_conversation_list() {
    let store = store_with_binding();
    touch(&store, "codex-1", 100);
    touch(&store, "conversation-1", 200);

    let before: Vec<String> = store
        .conversation_list_page("user-1", "thread-1", None, 50)
        .unwrap()
        .items
        .into_iter()
        .map(|item| item.conversation_id)
        .collect();

    store
        .set_conversation_user_title("user-1", "codex-1", "Chosen name")
        .unwrap();

    let after = store
        .conversation_list_page("user-1", "thread-1", None, 50)
        .unwrap();
    let ids: Vec<String> = after
        .items
        .iter()
        .map(|item| item.conversation_id.clone())
        .collect();
    assert_eq!(ids, before);
    assert_eq!(after.items[1].title, "Chosen name");
    assert_eq!(after.items[1].updated_at, 100);
}

#[test]
fn the_conversation_list_pages_by_a_stable_cursor_without_repeating_or_skipping_a_row() {
    let store = store_with_conversation();
    for index in 0..7 {
        let id = format!("codex-{index}");
        store
            .create_conversation_binding(binding(&id, "codex"))
            .unwrap();
        // Two conversations deliberately share a timestamp so the projection
        // has to rely on its conversation-id tie-breaker.
        touch(&store, &id, 1_000 + i64::from(index / 2));
    }
    touch(&store, "conversation-1", 1);

    let mut seen: Vec<String> = Vec::new();
    let mut cursor: Option<String> = None;
    loop {
        let page = store
            .conversation_list_page("user-1", "thread-1", cursor.as_deref(), 3)
            .unwrap();
        assert!(page.items.len() <= 3);
        seen.extend(page.items.iter().map(|item| item.conversation_id.clone()));
        match page.next_cursor {
            Some(next) => cursor = Some(next),
            None => break,
        }
    }

    assert_eq!(seen.len(), 8, "every conversation appears exactly once");
    let unique: std::collections::BTreeSet<&String> = seen.iter().collect();
    assert_eq!(unique.len(), seen.len(), "no row is repeated across pages");
    assert_eq!(
        seen.last().map(String::as_str),
        Some("conversation-1"),
        "the oldest conversation sorts last"
    );
}

#[test]
fn the_conversation_list_is_owner_and_worktree_scoped_and_hides_deleted_rows() {
    let store = store_with_binding();
    store
        .connection
        .lock()
        .unwrap()
        .execute_batch(
            "INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,state,created_at,updated_at) \
               VALUES('deleted-1','thread-1','user-1','Deleted','codex','generated','ready',1,9); \
             UPDATE conversations SET deleted_at=10 WHERE id='deleted-1';",
        )
        .unwrap();

    let ids: Vec<String> = store
        .conversation_list_page("user-1", "thread-1", None, 50)
        .unwrap()
        .items
        .into_iter()
        .map(|item| item.conversation_id)
        .collect();
    assert!(!ids.contains(&"deleted-1".to_string()));

    assert!(store
        .conversation_list_page("user-2", "thread-1", None, 50)
        .unwrap()
        .items
        .is_empty());
    assert!(store
        .conversation_list_page("user-1", "thread-2", None, 50)
        .unwrap()
        .items
        .is_empty());
}

#[test]
fn a_conversation_row_uses_last_known_labels_and_durable_activity() {
    let store = store_with_open_turn();
    store
        .record_harness_display_labels(
            "user-1",
            &[
                HarnessDisplayLabel {
                    harness_id: "codex",
                    model_id: None,
                    display_name: "Codex",
                },
                HarnessDisplayLabel {
                    harness_id: "codex",
                    model_id: Some("gpt-5-codex"),
                    display_name: "GPT-5 Codex",
                },
            ],
            500,
        )
        .unwrap();
    store
        .set_conversation_state("user-1", "codex-1", ConversationState::Working, 600)
        .unwrap();

    let page = store
        .conversation_list_page("user-1", "thread-1", None, 50)
        .unwrap();
    let row = page
        .items
        .iter()
        .find(|item| item.conversation_id == "codex-1")
        .expect("the bound conversation is listed");
    assert_eq!(row.agent_display_name.as_deref(), Some("Codex"));
    assert_eq!(row.model_display_name.as_deref(), Some("GPT-5 Codex"));
    assert_eq!(row.activity, ConversationListActivity::Working);
    assert!(row.is_active, "the durable restore pointer marks this row");

    // A crash leaves `working` behind with no open turn. The row must report
    // the durable truth instead of work no process is doing.
    store
        .complete_turn("turn-1", TurnTerminalState::Completed, 700)
        .unwrap();
    let page = store
        .conversation_list_page("user-1", "thread-1", None, 50)
        .unwrap();
    let row = page
        .items
        .iter()
        .find(|item| item.conversation_id == "codex-1")
        .unwrap();
    assert_eq!(row.activity, ConversationListActivity::Idle);
}

#[test]
fn an_unknown_agent_keeps_its_conversation_readable_without_exposing_an_identifier() {
    let store = store_with_binding();

    let page = store
        .conversation_list_page("user-1", "thread-1", None, 50)
        .unwrap();
    let row = page
        .items
        .iter()
        .find(|item| item.conversation_id == "codex-1")
        .unwrap();
    assert_eq!(row.agent_id.as_deref(), Some("codex"));
    assert_eq!(
        row.agent_display_name, None,
        "an unseen catalog has no label to show yet"
    );
    assert_eq!(row.title, "Fix the auth bridge");
}

#[test]
fn a_label_observed_by_one_account_never_leaks_into_another() {
    let store = store_with_binding();
    store
        .connection
        .lock()
        .unwrap()
        .execute_batch(
            "INSERT INTO users(id,email,updated_at,last_seen_at) \
               VALUES('user-2','other@example.com',1,1); \
             INSERT INTO repositories(id,user_id,name,origin,created_at,updated_at,path,base_branch) \
               VALUES('repository-2','user-2','exec','local',1,1,'/tmp/exec','main'); \
             INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path) \
               VALUES('thread-2','repository-2','user-2','Thread',1,1,1,'thread-2','/tmp/thread-2'); \
             INSERT INTO conversations( \
               id,thread_id,user_id,title,harness_id,selected_model_id,title_source,state,created_at,updated_at \
             ) VALUES('other-1','thread-2','user-2','Other','codex','gpt-5-codex','generated','ready',1,1);",
        )
        .unwrap();

    // An enterprise deployment alias one account can see must not describe
    // another account's conversation on the same machine.
    store
        .record_harness_display_labels(
            "user-1",
            &[HarnessDisplayLabel {
                harness_id: "codex",
                model_id: Some("gpt-5-codex"),
                display_name: "ACME Internal Codex",
            }],
            500,
        )
        .unwrap();

    let other = store
        .conversation_list_page("user-2", "thread-2", None, 50)
        .unwrap();
    assert_eq!(other.items.len(), 1);
    assert_eq!(other.items[0].model_display_name, None);

    let owner = store
        .conversation_list_page("user-1", "thread-1", None, 50)
        .unwrap();
    let row = owner
        .items
        .iter()
        .find(|item| item.conversation_id == "codex-1")
        .unwrap();
    assert_eq!(
        row.model_display_name.as_deref(),
        Some("ACME Internal Codex")
    );
}

#[test]
fn an_archived_worktree_leaves_the_active_conversation_list() {
    let store = store_with_binding();
    assert!(!store
        .conversation_list_page("user-1", "thread-1", None, 50)
        .unwrap()
        .items
        .is_empty());

    for state in ["archiving", "archived"] {
        store
            .connection
            .lock()
            .unwrap()
            .execute("UPDATE threads SET state=?1 WHERE id='thread-1'", [state])
            .unwrap();
        assert!(
            store
                .conversation_list_page("user-1", "thread-1", None, 50)
                .unwrap()
                .items
                .is_empty(),
            "a {state} worktree must not list conversations"
        );
    }
}

#[test]
fn archiving_a_worktree_rejects_late_conversation_admission() {
    let store = store_with_binding();
    store
        .connection
        .lock()
        .unwrap()
        .execute(
            "UPDATE threads SET state='archiving' WHERE id='thread-1'",
            [],
        )
        .unwrap();

    let error = store
        .create_conversation_binding(binding("late-session", "codex"))
        .unwrap_err();
    assert!(matches!(error, LedgerError::UnknownConversation));
    assert!(store
        .conversation_binding("user-1", "late-session")
        .unwrap()
        .is_none());
}

#[test]
fn opening_a_conversation_claims_the_restore_pointer_and_returns_its_history() {
    let store = store_with_open_turn();
    store
        .create_conversation_binding(binding("pi-1", "pi"))
        .unwrap();
    store
        .begin_user_turn(BeginUserTurn {
            item: user_message("user-message-2", "pi-1", "Check the other agent"),
            turn: NewTurn {
                id: "turn-2",
                conversation_id: "pi-1",
                user_item_id: "user-message-2",
                ..turn_for("turn-2", "user-message-2")
            },
        })
        .unwrap();

    let pointer = || -> Option<String> {
        store
            .connection
            .lock()
            .unwrap()
            .query_row(
                "SELECT last_active_conversation_id FROM threads WHERE id='thread-1'",
                [],
                |row| row.get(0),
            )
            .unwrap()
    };
    assert_eq!(
        pointer().as_deref(),
        Some("pi-1"),
        "the newest task selected it"
    );

    // Opening the older conversation must move the durable pointer, so a
    // restart returns to what the person actually opened.
    let opened = store.open_conversation("user-1", "codex-1", 100).unwrap();
    assert_eq!(opened.binding.id, "codex-1");
    assert_eq!(
        opened
            .items
            .last()
            .and_then(|item| item.text_content.clone()),
        Some("Prepare the migration".to_string()),
        "the page that paints the conversation comes back with the selection"
    );
    assert_eq!(opened.turns.len(), 1);
    assert_eq!(pointer().as_deref(), Some("codex-1"));

    let restored = store
        .thread_last_active_restore("user-1", "thread-1", 100)
        .unwrap()
        .expect("a restore pointer exists");
    assert_eq!(restored.binding.id, "codex-1");
}

#[test]
fn opening_a_conversation_does_not_reorder_the_list_or_the_thread_rail() {
    let store = store_with_open_turn();
    let before: (i64, i64) = store
        .connection
        .lock()
        .unwrap()
        .query_row(
            "SELECT (SELECT updated_at FROM conversations WHERE id='codex-1'), \
                    (SELECT last_active FROM threads WHERE id='thread-1')",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();

    store.open_conversation("user-1", "codex-1", 10).unwrap();

    let after: (i64, i64) = store
        .connection
        .lock()
        .unwrap()
        .query_row(
            "SELECT (SELECT updated_at FROM conversations WHERE id='codex-1'), \
                    (SELECT last_active FROM threads WHERE id='thread-1')",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(before, after, "reading history is not new activity");
}

#[test]
fn a_conversation_that_cannot_be_painted_never_moves_the_restore_pointer() {
    let store = store_with_open_turn();
    store
        .create_conversation_binding(binding("pi-1", "pi"))
        .unwrap();
    store.open_conversation("user-1", "pi-1", 100).unwrap();

    // Corrupt one stored sequence so assembling the transcript page fails the
    // way a damaged database would, after ownership already resolved.
    store
        .connection
        .lock()
        .unwrap()
        .execute(
            "UPDATE conversation_items SET sequence='not-a-sequence' WHERE id='user-message-1'",
            [],
        )
        .unwrap();

    assert!(
        store.open_conversation("user-1", "codex-1", 100).is_err(),
        "a conversation Exec cannot paint must not report success"
    );

    let pointer: Option<String> = store
        .connection
        .lock()
        .unwrap()
        .query_row(
            "SELECT last_active_conversation_id FROM threads WHERE id='thread-1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(
        pointer.as_deref(),
        Some("pi-1"),
        "a failed open leaves the last conversation the person could read selected"
    );
}

#[test]
fn opening_a_conversation_another_account_owns_is_refused() {
    let store = store_with_binding();
    assert!(matches!(
        store.open_conversation("user-2", "codex-1", 10),
        Err(LedgerError::UnknownConversation)
    ));
    assert!(matches!(
        store.open_conversation("user-1", "missing", 10),
        Err(LedgerError::UnknownConversation)
    ));
}

#[test]
fn a_malformed_cursor_is_rejected_instead_of_silently_restarting_the_list() {
    let store = store_with_binding();
    assert!(matches!(
        store.conversation_list_page("user-1", "thread-1", Some("not-a-cursor"), 50),
        Err(LedgerError::InvalidEvent(_))
    ));
}
#[path = "blank_item_title_tests.rs"]
mod blank_item_title_tests;
#[path = "commands_and_turn_fault_tests.rs"]
mod commands_and_turn_fault_tests;
#[path = "reconciliation_identity_tests.rs"]
mod reconciliation_identity_tests;
