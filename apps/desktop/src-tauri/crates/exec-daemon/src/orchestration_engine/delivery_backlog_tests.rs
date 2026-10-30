//! Delivered history must not consume the bounded pending-delivery page.

use super::*;

#[test]
fn pending_message_after_two_hundred_delivered_rows_is_pushed() {
    let h = setup();
    let wid = spawn_one(&h, "child", "codex");
    for i in 0..200 {
        let now = NOW + 2 + i * 61_000;
        let id = send_dir(&h, "child", "old directive", &format!("history-{i}"), now);
        let c = h.store.lock_connection().unwrap();
        c.execute(
            "UPDATE orchestration_messages SET delivered_at_ms = ?2 WHERE message_id = ?1",
            (&id, now),
        )
        .unwrap();
        c.execute(
            "INSERT INTO orchestration_inboxes(worker_id, acked_through, updated_at_ms) SELECT ?1, MAX(run_seq), ?2 FROM orchestration_messages WHERE to_worker_id = ?1 ON CONFLICT(worker_id) DO UPDATE SET acked_through = excluded.acked_through, updated_at_ms = excluded.updated_at_ms",
            (&wid, now),
        ).unwrap();
    }
    let now = NOW + 201 * 61_000;
    let id = send_dir(&h, "child", "new directive", "after-history", now);
    h.store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE orchestration_workers SET turn_phase = 'idle' WHERE id = ?1",
            (&wid,),
        )
        .unwrap();
    h.managed.prompts.lock().unwrap().clear();

    assert_eq!(h.engine.delivery_pump_pass(now + 1).unwrap(), 1);
    assert_eq!(row(&h, &id).lane.as_deref(), Some("wake"));
    assert!(h.managed.prompts.lock().unwrap()[0]
        .1
        .contains("new directive"));
}

#[test]
fn running_worker_without_an_open_turn_is_not_injected_or_acknowledged() {
    let h = setup();
    spawn_one(&h, "child", "codex");
    let cid = cid_of(&h);
    assert_eq!(h.store.latest_open_turn_id(&cid).unwrap(), None);
    let id = send_dir(&h, "child", "wait for a real turn", "no-open-turn", NOW + 2);

    assert_eq!(h.engine.delivery_pump_pass(NOW + 3).unwrap(), 0);
    assert!(h.managed.injected.lock().unwrap().is_empty());
    assert_eq!(row(&h, &id).lane.as_deref(), Some("in_band"));
    assert_eq!(row(&h, &id).delivered_at_ms, None);
}

/// A person can write to a parked agent directly. Its stored phase stays `idle` or
/// `waiting`, but the open turn proves it is working, and a wake would start a second
/// turn on top of the first. The message must reach the open turn instead.
#[test]
fn parked_agent_with_an_open_turn_gets_the_message_in_that_turn_not_a_second_one() {
    for parked in ["idle", "waiting"] {
        let h = setup();
        let wid = spawn_one(&h, "child", "codex");
        let cid = cid_of(&h);
        open_turn(&h, &cid);
        h.store
            .lock_connection()
            .unwrap()
            .execute(
                "UPDATE orchestration_workers SET turn_phase = ?2 WHERE id = ?1",
                (&wid, parked),
            )
            .unwrap();
        h.managed.prompts.lock().unwrap().clear();
        let id = send_dir(&h, "child", "also check expiry", "open-turn", NOW + 2);

        assert_eq!(h.engine.delivery_pump_pass(NOW + 3).unwrap(), 1, "{parked}");
        assert!(h.managed.prompts.lock().unwrap().is_empty(), "{parked}");
        assert_eq!(h.managed.injected.lock().unwrap().len(), 1, "{parked}");
        assert_eq!(row(&h, &id).lane.as_deref(), Some("steer"), "{parked}");
    }
}

pub(super) fn open_turn(h: &Harness, cid: &str) {
    use exec_domain::store::ledger::{
        AppendItem, BeginUserTurn, ContentOrigin, ItemKind, ItemSource, NewTurn,
    };
    let item_id = uuid::Uuid::new_v4().to_string();
    let turn_id = uuid::Uuid::new_v4().to_string();
    h.store
        .begin_user_turn_with_attachments(
            BeginUserTurn {
                item: AppendItem {
                    id: &item_id,
                    conversation_id: cid,
                    user_id: "user-1",
                    source: ItemSource::User,
                    kind: ItemKind::UserMessage,
                    native_event_id: None,
                    turn_id: None,
                    parent_item_id: None,
                    content_origin: ContentOrigin::HumanProvided,
                    rights_basis: "user_authored",
                    text_content: Some("Work"),
                    payload_json: None,
                    now: NOW / 1000,
                },
                turn: NewTurn {
                    id: &turn_id,
                    conversation_id: cid,
                    user_item_id: &item_id,
                    native_turn_id: None,
                    harness_id: "codex",
                    model_id: None,
                    adapter_version: None,
                    now: NOW / 1000,
                },
            },
            &[],
        )
        .unwrap();
}
