//! L2 atomic ledger writer.
//!
//! Feature: `planning/features/2026-07-30-worktree-conversation-ledger.md` (L2).
//!
//! Each test names the corruption it prevents. The three the Technical PRD calls
//! out explicitly are idempotency (a replayed native event), ordering (a gapless
//! per-conversation sequence), and crash replay (zero or one complete item).

use std::sync::Arc;

use super::*;
use crate::harness_host::protocol::{
    HarnessEvent, HarnessEventEnvelope, MessageCompletedEvent, MessageDeltaEvent,
    PhaseChangedEvent, SessionPhase,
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

/// A conversation with a real harness binding, ready for appends.
fn store_with_binding() -> Store {
    let store = store_with_conversation();
    store
        .create_conversation_binding(binding("codex-1", "codex"))
        .unwrap();
    store
        .bind_native_session("user-1", "codex-1", Some("thread_abc"), None, None, 101)
        .unwrap();
    store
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
        .bind_native_session("user-1", "codex-1", Some("thread_abc"), None, None, 200)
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
fn a_completed_native_message_is_durable_once_while_streaming_deltas_are_transient() {
    let store = store_with_binding();
    let delta = HarnessEventEnvelope {
        at: 199,
        event: HarnessEvent::MessageDeltaEvent(MessageDeltaEvent {
            item_id: "native-message-1".into(),
            kind: "message_delta".into(),
            text: "The migration".into(),
        }),
        event_id: "event-delta-1".into(),
        sequence: 2,
        session_id: Some("codex-1".into()),
    };
    let completed = HarnessEventEnvelope {
        at: 200,
        event: HarnessEvent::MessageCompletedEvent(MessageCompletedEvent {
            item_id: "native-message-1".into(),
            kind: "message_completed".into(),
            text: "The migration is ready.".into(),
        }),
        event_id: "event-message-1".into(),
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
    assert_eq!(timeline.len(), 1, "a replay must not duplicate a message");
    assert_eq!(timeline[0].kind, "assistant_message");
    assert_eq!(
        timeline[0].text_content.as_deref(),
        Some("The migration is ready.")
    );
    assert_eq!(timeline[0].source, "harness");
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
        event: HarnessEvent::PhaseChangedEvent(PhaseChangedEvent {
            kind: "phase_changed".into(),
            phase: SessionPhase::Working,
        }),
        event_id: "phase-working".into(),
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

    let conversations = store.thread_conversations("user-1", "thread-1").unwrap();

    let ids: Vec<&str> = conversations.iter().map(|c| c.id.as_str()).collect();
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
