//! Failure observations pause once and preserve workspaces.
use super::test_support::{add_queued_run, world, World, NOW};

fn running() -> World {
    let world = world();
    add_queued_run(&world.store, 1);
    world.engine.pass();
    world.sessions.run_one_start();
    world.engine.pass();
    world
}

fn state(world: &World, state: &str, terminal: Option<&str>, error: Option<&str>, activity: i64) {
    let id = world.run_text("run-1", "parent_conversation_id");
    let connection = world.store.lock_connection().unwrap();
    connection
        .execute(
            "UPDATE conversations SET state=?1,updated_at=?2 WHERE id=?3",
            (state, activity, &id),
        )
        .unwrap();
    connection.execute("INSERT INTO conversation_items(id,conversation_id,user_id,sequence,source,kind,content_origin,created_at) VALUES('item',?1,'user-1',1,'user','user_message','human_provided',?2)", (&id, activity)).unwrap();
    connection.execute("INSERT INTO conversation_turns(id,conversation_id,user_item_id,ordinal,harness_id,started_at,terminal_state,created_at) VALUES('turn',?1,'item',1,'codex',?2,?3,?2)", (&id,activity,terminal)).unwrap();
    if let Some(error) = error {
        connection.execute("INSERT INTO conversation_items(id,conversation_id,user_id,sequence,source,kind,content_origin,text_content,created_at) VALUES('error',?1,'user-1',2,'harness','error','harness_generated',?2,?3)", (&id,error,activity)).unwrap();
    }
}

#[test]
fn every_observed_runtime_failure_pauses_and_notifies_once() {
    for (state_name, terminal, error, code) in [
        ("closed", Some("completed"), None, "session_closed"),
        ("failed", None, None, "agent_crashed"),
        (
            "waiting",
            None,
            Some("Approve the command"),
            "agent_waiting_for_person",
        ),
        (
            "idle",
            Some("failed"),
            Some("429 Too Many Requests"),
            "provider_rate_limited",
        ),
        (
            "idle",
            Some("failed"),
            Some("401 Unauthorized"),
            "provider_auth",
        ),
        (
            "idle",
            Some("failed"),
            Some("read ECONNRESET"),
            "provider_unreachable",
        ),
        (
            "idle",
            Some("failed"),
            Some("503 Service Unavailable"),
            "provider_unavailable",
        ),
        (
            "idle",
            Some("failed"),
            Some("model not found"),
            "model_unavailable",
        ),
        (
            "idle",
            Some("failed"),
            Some("context length exceeded"),
            "context_exceeded",
        ),
        (
            "idle",
            Some("failed"),
            Some("Unexpected vendor error"),
            "agent_error",
        ),
    ] {
        let world = running();
        state(&world, state_name, terminal, error, NOW / 1000);
        world.engine.health_with(|_| true).unwrap();
        assert_eq!(world.run_text("run-1", "COALESCE(pause_code,'none')"), code);
        world.engine.health_with(|_| true).unwrap();
        let connection = world.store.lock_connection().unwrap();
        assert_eq!(
            connection
                .query_row("SELECT COUNT(*) FROM notifications", [], |row| row
                    .get::<_, i64>(0))
                .unwrap(),
            1
        );
        assert_eq!(
            connection
                .query_row("SELECT state FROM threads", [], |row| row
                    .get::<_, String>(0))
                .unwrap(),
            "active"
        );
    }
}

#[test]
fn missing_or_archived_workspaces_pause_without_deleting_work() {
    for archived in [false, true] {
        let world = running();
        if archived {
            world
                .store
                .lock_connection()
                .unwrap()
                .execute("UPDATE threads SET state='archived'", [])
                .unwrap();
        }
        world.engine.health_with(|_| archived).unwrap();
        assert_eq!(
            world.run_text("run-1", "COALESCE(pause_code,'none')"),
            "workspace_removed"
        );
    }
}

#[test]
fn thirty_minutes_without_activity_pauses_only_an_inflight_turn() {
    for terminal in [None, Some("completed")] {
        let world = running();
        state(&world, "working", terminal, None, NOW / 1000 - 1799);
        world.engine.health_with(|_| true).unwrap();
        assert_eq!(world.run_text("run-1", "phase"), "running");
        world.advance(1000);
        world.engine.health_with(|_| true).unwrap();
        assert_eq!(
            world.run_text("run-1", "COALESCE(pause_code,'none')"),
            if terminal.is_none() {
                "agent_stalled"
            } else {
                "none"
            }
        );
    }
}
