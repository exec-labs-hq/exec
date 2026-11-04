//! Unclaimed urgent or oversized rows cannot authorize an autonomous batch.
use super::*;
use exec_domain::sessions::spec::MAX_MANAGED_PROMPT_BYTES;

fn human(h: &Harness, key: &str, interrupt: bool) -> String {
    h.service
        .person_send(
            "user-1",
            &PersonSend {
                run_id: h.run_id.clone(),
                to: "/root".into(),
                kind: MessageKind::Directive,
                text: "Human direction".into(),
                re: None,
                interrupt,
                key: key.into(),
            },
            NOW + 1,
        )
        .unwrap()
        .message
        .message_id
}
fn capped(h: &Harness) {
    h.store.anchor_parent_wake(&h.run_id, NOW - 10_000).unwrap();
    h.store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE orchestration_parent_wakes SET wakes_in_window=15 WHERE run_id=?1",
            [&h.run_id],
        )
        .unwrap();
}

#[test]
fn trailing_interrupt_cannot_bypass_cap_for_the_preceding_autonomous_batch() {
    let h = personal();
    capped(&h);
    let automatic = notice(&h, "automatic", NOW);
    let interrupt = human(&h, "interrupt", true);
    assert_eq!(h.engine.delivery_pump_pass(NOW + 10_000).unwrap(), 0);
    assert!(h.managed.prompts.lock().unwrap().is_empty());
    assert_eq!(row(&h, &automatic).delivered_at_ms, None);
    assert_eq!(row(&h, &interrupt).interrupt_started_at_ms, None);
    assert_eq!(spent(&h), 15);
    resume_with_real_human_turn(&h);
    assert_eq!(h.engine.delivery_pump_pass(NOW + 11_000).unwrap(), 1);
    assert!(row(&h, &automatic).delivered_at_ms.is_some());
    assert_eq!(row(&h, &interrupt).interrupt_started_at_ms, None);
    assert_eq!(h.engine.delivery_pump_pass(NOW + 11_001).unwrap(), 1);
    assert!(row(&h, &interrupt).delivered_at_ms.is_some());
    assert_eq!(
        *h.managed.stopped.lock().unwrap(),
        vec![(h.root_conv.clone(), true)]
    );
}

#[test]
fn unclaimed_oversized_human_directive_cannot_bypass_debounce_or_change_batch_count() {
    let h = personal();
    let automatic = notice(&h, "automatic-one", NOW);
    let second = notice(&h, "automatic-two", NOW);
    for (id, label) in [
        (&automatic, "bounded automatic one"),
        (&second, "bounded automatic two"),
    ] {
        h.store
            .lock_connection()
            .unwrap()
            .execute(
                "UPDATE orchestration_messages SET text=?2 WHERE message_id=?1",
                (id, format!("{label} {}", "🧭".repeat(3900))),
            )
            .unwrap();
    }
    let oversized = h
        .service
        .person_send(
            "user-1",
            &PersonSend {
                run_id: h.run_id.clone(),
                to: "/root".into(),
                kind: MessageKind::Directive,
                text: "🧪".repeat(3900),
                re: None,
                interrupt: false,
                key: "overflowing-human".into(),
            },
            NOW + 1,
        )
        .unwrap()
        .message
        .message_id;
    assert_eq!(h.engine.delivery_pump_pass(NOW + 1_999).unwrap(), 0);
    assert_eq!(h.engine.delivery_pump_pass(NOW + 2_000).unwrap(), 2);
    let prompts = h.managed.prompts.lock().unwrap();
    assert_eq!(prompts.len(), 1);
    assert!(prompts[0].1.len() <= MAX_MANAGED_PROMPT_BYTES);
    assert!(prompts[0].1.contains("bounded automatic one"));
    assert!(!prompts[0].1.contains('🧪'));
    drop(prompts);
    assert!(row(&h, &automatic).delivered_at_ms.is_some());
    assert_eq!(row(&h, &oversized).delivered_at_ms, None);
    let pending: i64 = h
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT pending_mail_at_last_wake FROM orchestration_parent_wakes WHERE run_id=?1",
            [&h.run_id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(
        pending, 2,
        "only the claimed prompt contributes wake inputs"
    );
}

fn resume_with_real_human_turn(h: &Harness) {
    use exec_domain::store::ledger::{
        AppendItem, BeginUserTurn, ContentOrigin, ItemKind, ItemSource, NewTurn, TurnTerminalState,
    };
    let id = "human-resume";
    let now = (NOW + 10_000) / 1000;
    h.store
        .begin_user_turn(BeginUserTurn {
            item: AppendItem {
                id,
                conversation_id: &h.root_conv,
                user_id: "user-1",
                source: ItemSource::User,
                kind: ItemKind::UserMessage,
                native_event_id: Some(id),
                turn_id: None,
                parent_item_id: None,
                content_origin: ContentOrigin::HumanProvided,
                rights_basis: "user_authored",
                text_content: Some("Continue"),
                payload_json: None,
                now,
            },
            turn: NewTurn {
                id,
                conversation_id: &h.root_conv,
                user_item_id: id,
                native_turn_id: Some(id),
                harness_id: "codex",
                model_id: None,
                adapter_version: None,
                now,
            },
        })
        .unwrap();
    h.store
        .complete_turn(id, TurnTerminalState::Completed, now)
        .unwrap();
    assert_eq!(
        spent(h),
        0,
        "a canonical human boundary resumes autonomous progress"
    );
}
