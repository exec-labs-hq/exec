//! The swarm strip hears when the chat that leads a Run, or a worker's chat, changes state.

use std::sync::Mutex;

use super::events::{notify_agent_state_changed, ORCHESTRATION_CHANGED};
use crate::event_sink::{EventScope, EventSink};
use crate::store::orchestration::message_fixture::swarm;

#[derive(Default)]
struct Recorded(Mutex<Vec<(String, serde_json::Value)>>);

impl EventSink for Recorded {
    fn publish(&self, _: EventScope, event: &str, payload: serde_json::Value) {
        self.0.lock().unwrap().push((event.to_owned(), payload));
    }
}

#[test]
fn a_lead_changing_state_announces_its_workspace() {
    let swarm = swarm();
    let sink = Recorded::default();
    notify_agent_state_changed(&swarm.store, &sink, "conversation-1");
    let seen = sink.0.lock().unwrap();
    assert_eq!(seen.len(), 1, "{seen:?}");
    assert_eq!(seen[0].0, ORCHESTRATION_CHANGED);
    assert_eq!(seen[0].1["threadId"], "thread-1");
}

#[test]
fn a_chat_that_belongs_to_no_run_announces_nothing() {
    let swarm = swarm();
    let sink = Recorded::default();
    notify_agent_state_changed(&swarm.store, &sink, "some-other-chat");
    assert!(sink.0.lock().unwrap().is_empty());
}

#[test]
fn a_chat_whose_run_was_dismissed_announces_nothing() {
    let swarm = swarm();
    swarm
        .store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE runs SET phase='settled', outcome='stopped', ended_at_ms=1 WHERE id=?1",
            [&swarm.run_id],
        )
        .unwrap();
    let sink = Recorded::default();
    notify_agent_state_changed(&swarm.store, &sink, "conversation-1");
    assert!(sink.0.lock().unwrap().is_empty());
}

#[test]
fn a_workers_chat_announces_its_workspace_too() {
    let swarm = swarm();
    let connection = swarm.store.lock_connection().unwrap();
    connection
        .execute(
            "INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at)
             VALUES('worker-chat','thread-1','user-1','Worker','codex','generated',1,1)",
            [],
        )
        .unwrap();
    connection
        .execute(
            "INSERT INTO orchestration_worker_attempts(
               worker_id,generation,candidate_position,interface_mode,harness_id,
               child_conversation_id,state,may_have_mutated,started_at_ms
             ) VALUES(?1,1,0,'managed','codex','worker-chat','running',0,1)",
            [&swarm.a.id],
        )
        .unwrap();
    drop(connection);
    let sink = Recorded::default();
    notify_agent_state_changed(&swarm.store, &sink, "worker-chat");
    let seen = sink.0.lock().unwrap();
    assert_eq!(seen.len(), 1, "{seen:?}");
    assert_eq!(seen[0].1["threadId"], "thread-1");
}
