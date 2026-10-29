use super::message_fixture::NOW;
use super::send_fixture::{bound_swarm, outgoing};
use crate::orchestration::message::MessageKind;

#[test]
fn counts_cover_every_session_and_the_popover_is_bounded_to_eight() {
    let swarm = bound_swarm();
    for i in 0..10 {
        swarm.exec(
            "INSERT INTO orchestration_queued_requests(queue_id,user_id,thread_id,parent_conversation_id,role_id,task,title,created_at_ms)
             VALUES(?1,'user-1','thread-1','conversation-1','builtin_investigator','t','Queued',?2)",
            rusqlite::params![format!("q{i}"), i],
        );
    }
    let sessions = swarm
        .store
        .orchestration_thread_sessions("user-1", "thread-1")
        .unwrap();
    assert_eq!(sessions.sessions.len(), 8);
    assert_eq!(sessions.counts.waiting, 10);
    assert_eq!(sessions.counts.working, 3);
    assert_eq!(sessions.sessions[0].status_state, "working");
    assert_eq!(sessions.active_parallel_count, 3);
}

#[test]
fn a_question_to_a_working_parent_is_not_needs_you_until_the_parent_goes_idle() {
    let swarm = bound_swarm();
    swarm
        .say(&swarm.a, &outgoing("parent", MessageKind::Question, "q1"))
        .unwrap();
    let read = || {
        swarm
            .store
            .orchestration_thread_sessions("user-1", "thread-1")
            .unwrap()
    };
    assert_eq!(read().counts.needs_you, 0);

    swarm.exec(
        "UPDATE orchestration_workers SET turn_phase = 'idle' WHERE id = ?1",
        [&swarm.root.id],
    );
    let after = read();
    assert_eq!(after.counts.needs_you, 1);
    assert_eq!(after.sessions[0].status_label, "Needs you");
}

#[test]
fn a_failure_stays_unseen_until_that_session_is_opened() {
    let swarm = bound_swarm();
    swarm.exec(
        "UPDATE orchestration_workers SET state = 'failed', updated_at_ms = ?2 WHERE id = ?1",
        rusqlite::params![swarm.b.id, NOW],
    );
    let read = || {
        swarm
            .store
            .orchestration_thread_sessions("user-1", "thread-1")
            .unwrap()
    };
    assert_eq!(read().counts.failed_unseen, 1);

    swarm
        .store
        .orchestration_thread_session_seen("user-1", "thread-1", "someone-else", NOW + 5)
        .unwrap();
    assert_eq!(
        read().counts.failed_unseen,
        1,
        "another session does not clear it"
    );

    swarm
        .store
        .orchestration_thread_session_seen("user-1", "thread-1", &swarm.b.id, NOW + 5)
        .unwrap();
    assert_eq!(read().counts.failed_unseen, 0);
}

#[test]
fn a_failed_chat_is_unseen_once_and_marks_seen_by_its_own_id() {
    let swarm = bound_swarm();
    swarm
        .store
        .set_conversation_state(
            "user-1",
            "conversation-1",
            crate::store::ledger::ConversationState::Failed,
            100,
        )
        .unwrap();
    let read = || {
        swarm
            .store
            .orchestration_thread_sessions("user-1", "thread-1")
            .unwrap()
    };
    assert_eq!(read().counts.failed_unseen, 1);
    swarm
        .store
        .orchestration_thread_session_seen("user-1", "thread-1", "conversation-1", 100_001)
        .unwrap();
    assert_eq!(read().counts.failed_unseen, 0);
}

#[test]
fn a_paused_run_is_counted_on_its_workspace() {
    let swarm = bound_swarm();
    swarm.store.anchor_parent_wake(&swarm.run_id, NOW).unwrap();
    swarm.store.pause_parent_wakes(&swarm.run_id, NOW).unwrap();
    let sessions = swarm
        .store
        .orchestration_thread_sessions("user-1", "thread-1")
        .unwrap();
    assert_eq!(sessions.counts.paused, 1);
}

#[test]
fn a_caller_can_ask_for_every_session_and_the_count_still_matches() {
    let swarm = bound_swarm();
    for i in 0..10 {
        swarm.exec(
            "INSERT INTO orchestration_queued_requests(queue_id,user_id,thread_id,parent_conversation_id,role_id,task,title,created_at_ms)
             VALUES(?1,'user-1','thread-1','conversation-1','builtin_investigator','t','Queued',?2)",
            rusqlite::params![format!("q{i}"), i],
        );
    }
    let all = swarm
        .store
        .orchestration_thread_sessions_limited("user-1", "thread-1", 100)
        .unwrap();
    assert_eq!(all.sessions.len() as i64, all.counts.total);
    assert!(all.sessions.len() > 8);
    let ranks: Vec<_> = all
        .sessions
        .iter()
        .map(|s| s.status_state.as_str())
        .collect();
    assert_eq!(ranks[0], "working", "the most pressing stay first");
}

#[test]
fn the_row_limit_is_always_at_least_one_and_never_unbounded() {
    use super::thread_sessions::{clamp_rows, SESSION_ROWS_ALL_MAX};
    assert_eq!(clamp_rows(0), 1);
    assert_eq!(clamp_rows(-5), 1);
    assert_eq!(clamp_rows(8), 8);
    assert_eq!(clamp_rows(i64::MAX), SESSION_ROWS_ALL_MAX);
}

#[test]
fn worker_and_pasted_sessions_surface_truncated_chat_content_and_timestamps() {
    let swarm = bound_swarm();
    swarm.exec(
        "UPDATE orchestration_workers SET title = 'Investigator', \
         task = 'Trace the OAuth token refresh race condition across concurrent tabs', \
         updated_at_ms = 1762000123000 WHERE id = ?1",
        [&swarm.a.id],
    );

    let temp_dir = tempfile::tempdir().unwrap();
    let pasted_path = temp_dir.path().join("pasted-text.txt");
    std::fs::write(
        &pasted_path,
        "Redesign the session popover so each row shows the harness icon, truncated chat, timestamp, and status token",
    )
    .unwrap();
    swarm.exec(
        "UPDATE conversations SET title = 'Attached 1 file: Pasted text.txt', updated_at = 1762000456 \
         WHERE id = 'conversation-1'",
        [],
    );
    swarm.exec(
        "INSERT INTO artifact_objects(id, user_id, conversation_id, sha256, byte_count, media_type, classification, storage_path, created_at) \
         VALUES('art-1', 'user-1', 'conversation-1', ?1, 108, 'text/plain', 'other', ?2, 1762000456)",
        rusqlite::params!["a".repeat(64), pasted_path.to_string_lossy().to_string()],
    );

    let sessions = swarm
        .store
        .orchestration_thread_sessions("user-1", "thread-1")
        .unwrap();

    let worker_a = sessions
        .sessions
        .iter()
        .find(|s| s.id == swarm.a.id)
        .unwrap();
    assert_ne!(worker_a.title, "Investigator");
    assert!(
        worker_a
            .title
            .starts_with("Trace the OAuth token refresh race condition"),
        "expected task-derived title, got {}",
        worker_a.title
    );
    assert_eq!(worker_a.updated_at_ms, 1_762_000_123_000);

    let root_chat = sessions
        .sessions
        .iter()
        .find(|s| s.id == "conversation-1")
        .unwrap();
    assert!(
        !root_chat.title.starts_with("Attached "),
        "expected healed pasted content title, got {}",
        root_chat.title
    );
    assert!(
        root_chat.title.starts_with("Redesign the session popover"),
        "got {}",
        root_chat.title
    );
    assert_eq!(root_chat.updated_at_ms, 1_762_000_456_000);
}

#[test]
fn empty_conversations_without_assistant_messages_or_tool_calls_are_ignored() {
    let swarm = bound_swarm();
    // Insert an empty failed conversation with a control run and zero child workers or items.
    swarm.exec(
        "INSERT INTO conversations(id, thread_id, user_id, title, created_at, updated_at, \
           harness_id, adapter_version, transcript_protocol, state, failed_at_ms) \
         VALUES('empty-failed-1', 'thread-1', 'user-1', 'New chat', 100, 1762000999, \
           'opencode', '1.0', 'v1', 'failed', 1762000999000)",
        [],
    );
    swarm
        .store
        .ensure_control_run(super::ControlRunRequest {
            user_id: "user-1",
            thread_id: "thread-1",
            conversation_id: "empty-failed-1",
            objective: "New chat",
            now_ms: NOW,
        })
        .unwrap();
    // Insert a valid conversation that has at least one tool call (`activity`) item.
    swarm.exec(
        "INSERT INTO conversations(id, thread_id, user_id, title, created_at, updated_at, \
           harness_id, adapter_version, transcript_protocol, state) \
         VALUES('valid-chat-1', 'thread-1', 'user-1', 'Audit session modal filtering', 100, 1762000888, \
           'opencode', '1.0', 'v1', 'ready')",
        [],
    );
    swarm.exec(
        "INSERT INTO conversation_items(id, conversation_id, user_id, sequence, source, kind, \
           content_origin, text_content, created_at) \
         VALUES('item-v1', 'valid-chat-1', 'user-1', 1, 'harness', 'activity', \
           'harness_generated', 'Ran rg thread_sessions', 100)",
        [],
    );

    let sessions = swarm
        .store
        .orchestration_thread_sessions_limited("user-1", "thread-1", 100)
        .unwrap();

    assert!(
        sessions.sessions.iter().all(|s| s.id != "empty-failed-1"),
        "empty failed conversation should not appear in sessions modal"
    );
    assert_eq!(sessions.counts.failed_unseen, 0);
    let valid = sessions
        .sessions
        .iter()
        .find(|s| s.id == "valid-chat-1")
        .expect("conversation with a tool call item must appear");
    assert_eq!(valid.title, "Audit session modal filtering");
}
