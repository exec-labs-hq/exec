//! A stale wake observation cannot overwrite a newly accepted human boundary.
use super::*;
use crate::store::ledger::{
    AppendItem, BeginUserTurn, ContentOrigin, ItemKind, ItemSource, NewTurn,
};
use crate::store::orchestration::ControlRunRequest;

fn fixture() -> (Store, String) {
    let store = crate::store::tests::store_with_conversation();
    store.lock_connection().unwrap().execute_batch(
        "INSERT INTO threads(id,user_id,title,last_active,created_at,updated_at,branch,worktree_path,kind)
         VALUES('personal-thread','user-1','Personal',1,1,1,'','/tmp/personal','task');
         INSERT INTO conversations(id,thread_id,user_id,title,harness_id,created_at,updated_at,purpose)
         VALUES('personal','personal-thread','user-1','Personal','codex',1,1,'personal');"
    ).unwrap();
    let root = store
        .ensure_control_run(ControlRunRequest {
            user_id: "user-1",
            thread_id: "personal-thread",
            conversation_id: "personal",
            objective: "Personal",
            now_ms: 1,
        })
        .unwrap();
    for i in 0..15 {
        store
            .record_parent_wake(&root.run_id, 1, 0, 100 + i)
            .unwrap();
    }
    (store, root.run_id)
}
fn human() -> BeginUserTurn<'static> {
    BeginUserTurn {
        item: AppendItem {
            id: "human",
            conversation_id: "personal",
            user_id: "user-1",
            source: ItemSource::User,
            kind: ItemKind::UserMessage,
            native_event_id: Some("human"),
            turn_id: None,
            parent_item_id: None,
            content_origin: ContentOrigin::HumanProvided,
            rights_basis: "user_authored",
            text_content: Some("Continue"),
            payload_json: None,
            now: 100,
        },
        turn: NewTurn {
            id: "human",
            conversation_id: "personal",
            user_item_id: "human",
            native_turn_id: Some("human"),
            harness_id: "codex",
            model_id: None,
            adapter_version: None,
            now: 100,
        },
    }
}
fn state(store: &Store, run: &str) -> (i64, Option<i64>, i64) {
    store.lock_connection().unwrap().query_row("SELECT wakes_in_window,paused_at_ms,updated_at_ms FROM orchestration_parent_wakes WHERE run_id=?1",
        [run],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).unwrap()
}

#[test]
fn stale_pause_cannot_override_the_canonical_human_turn_reset() {
    let (store, run) = fixture();
    assert_eq!(
        state(&store, &run).0,
        15,
        "the delivery adapter observed an exhausted budget"
    );
    store.begin_user_turn(human()).unwrap();
    assert!(!store
        .pause_personal_wakes_if_exhausted(&run, 100_001)
        .unwrap());
    assert_eq!(state(&store, &run), (0, None, 100_000));
}

#[test]
fn stale_pause_cannot_override_explicit_continue_reset() {
    let (store, run) = fixture();
    assert_eq!(state(&store, &run).0, 15);
    assert!(store.resume_parent_wakes(&run, 200).unwrap());
    assert!(!store.pause_personal_wakes_if_exhausted(&run, 201).unwrap());
    assert_eq!(state(&store, &run), (0, None, 200));
}

#[test]
fn an_exhausted_personal_budget_pauses_once_and_keeps_its_first_pause_time() {
    let (store, run) = fixture();
    assert!(store.pause_personal_wakes_if_exhausted(&run, 200).unwrap());
    assert!(!store.pause_personal_wakes_if_exhausted(&run, 201).unwrap());
    assert_eq!(state(&store, &run), (15, Some(200), 200));
}
