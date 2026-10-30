//! Which chats are held to a file policy: delegated workers, never the person's own chat.

use super::*;
use crate::store::orchestration::message_fixture::swarm;

/// Give `worker_id` a conversation of its own, the way a launched worker has one.
fn conversation_for(store: &Store, worker_id: &str, conversation_id: &str, capability: &str) {
    let connection = store.lock_connection().unwrap();
    connection
        .execute(
            "INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at)
             VALUES(?1,'thread-1','user-1','Worker','opencode','generated',1,1)",
            [conversation_id],
        )
        .unwrap();
    connection
        .execute(
            "UPDATE orchestration_workers SET mutation_capability=?2 WHERE id=?1",
            [worker_id, capability],
        )
        .unwrap();
    connection
        .execute(
            "INSERT INTO orchestration_worker_attempts(
               worker_id,generation,candidate_position,interface_mode,harness_id,
               child_conversation_id,state,may_have_mutated,started_at_ms
             ) VALUES(?1,1,0,'managed','opencode',?2,'running',0,1)",
            [worker_id, conversation_id],
        )
        .unwrap();
}

#[tokio::test]
async fn the_persons_own_chat_is_not_held_to_a_file_policy() {
    let swarm = swarm();
    // The chat's root is recorded read-only as a placeholder. That is not a restriction on the
    // person's agent: OpenCode refuses to start under it, and every other agent loses its edits.
    let policy = resolve_conversation_file_policy(swarm.store.clone(), "conversation-1".into())
        .await
        .unwrap();
    assert!(policy.is_none(), "{policy:?}");
}

#[tokio::test]
async fn a_read_only_worker_is_held_to_read_only() {
    let swarm = swarm();
    conversation_for(&swarm.store, &swarm.a.id, "worker-chat", "read_only");
    let policy = resolve_conversation_file_policy(swarm.store.clone(), "worker-chat".into())
        .await
        .unwrap();
    assert!(matches!(
        policy,
        Some(protocol::HarnessFilePolicy::ReadOnly)
    ));
}

#[tokio::test]
async fn a_mutating_worker_is_held_to_mutating() {
    let swarm = swarm();
    conversation_for(&swarm.store, &swarm.b.id, "worker-chat", "mutating");
    let policy = resolve_conversation_file_policy(swarm.store.clone(), "worker-chat".into())
        .await
        .unwrap();
    assert!(matches!(
        policy,
        Some(protocol::HarnessFilePolicy::Mutating)
    ));
}
