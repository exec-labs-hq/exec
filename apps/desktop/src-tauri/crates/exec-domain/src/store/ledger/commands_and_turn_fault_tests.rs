//! Regression tests for host turn-fault fallback SQL and oversized catalog state events.

use super::*;
use crate::harness_host::protocol::{CommandsChangedEvent, HarnessCommand};

#[test]
fn fail_host_turn_without_explicit_turn_id_settles_latest_open_turn_without_sql_error() {
    let store = store_with_binding();
    store
        .begin_user_turn(BeginUserTurn {
            item: user_message("user-msg-open", "codex-1", "Hello"),
            turn: NewTurn {
                id: "turn-open-1",
                conversation_id: "codex-1",
                user_item_id: "user-msg-open",
                native_turn_id: None,
                harness_id: "codex",
                model_id: Some("gpt-5"),
                adapter_version: Some("1.0"),
                now: 200,
            },
        })
        .unwrap();

    store
        .fail_host_turn(
            "codex-1",
            None,
            QuarantineDiagnostic {
                category: "event_persistence",
                event_id: Some("ev-1"),
                detail: Some("test_detail"),
            },
            205,
        )
        .expect(
            "fail_host_turn with exec_turn_id=None must not fail with no such column: opened_at",
        );

    let terminal: Option<String> = store
        .connection
        .lock()
        .unwrap()
        .query_row(
            "SELECT terminal_state FROM conversation_turns WHERE id='turn-open-1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(terminal.as_deref(), Some("failed"));
}

#[test]
fn oversized_commands_changed_event_does_not_fail_ledger_persistence() {
    let store = store_with_binding();
    let commands = (0..80)
        .map(|index| HarnessCommand {
            argument_hint: Some("instructions for the skill".into()),
            description: Some("x".repeat(600)),
            executable: true,
            id: format!("copilot:skill-{index}"),
            slash: format!("/skill-{index}"),
            title: format!("/skill-{index}"),
        })
        .collect::<Vec<_>>();
    let envelope = HarnessEventEnvelope {
        at: 210,
        binding_generation: Some(1),
        event: HarnessEvent::CommandsChangedEvent(CommandsChangedEvent {
            commands,
            kind: "commands_changed".into(),
        }),
        event_id: "codex-1:commands-changed:1".into(),
        exec_turn_id: None,
        runtime: None,
        sequence: 1,
        session_id: Some("codex-1".into()),
    };

    store
        .append_harness_event("codex-1", &envelope, 210)
        .expect("oversized commands_changed catalog snapshot must not poison the conversation");
}
