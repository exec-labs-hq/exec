//! A reattached chat gets Exec tools again, and only the chats that may have them.

use super::*;
use crate::orchestration::types::OrchestrationAccess;
use crate::store::mcp_capabilities::ConversationScope;
use crate::store::orchestration::message_fixture::{swarm, NOW};

fn verified(store: &Store, token: &str) -> Option<ConversationScope> {
    store.verify_conversation_capability(token, NOW).unwrap()
}

#[test]
fn a_reattached_chat_gets_a_delegate_capability_for_its_own_run() {
    let swarm = swarm();
    let token = issue_resume_capability(&swarm.store, "user-1", "thread-1", "conversation-1", NOW)
        .unwrap()
        .expect("the person's own chat is issued a capability");
    let scope = verified(&swarm.store, &token).expect("the capability is valid");
    assert_eq!(scope.conversation_id, "conversation-1");
    assert_eq!(scope.run_id.as_deref(), Some(swarm.run_id.as_str()));
    assert_eq!(scope.orchestration, OrchestrationAccess::Delegate);
}

#[test]
fn a_chat_whose_run_was_dismissed_still_gets_one() {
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
    let token = issue_resume_capability(&swarm.store, "user-1", "thread-1", "conversation-1", NOW)
        .unwrap()
        .expect("dismissing the strip must not take the tools away");
    let scope = verified(&swarm.store, &token).unwrap();
    assert_ne!(
        scope.run_id.as_deref(),
        Some(swarm.run_id.as_str()),
        "a new control run"
    );
}

#[test]
fn a_delegated_workers_chat_is_given_nothing() {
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
    let token =
        issue_resume_capability(&swarm.store, "user-1", "thread-1", "worker-chat", NOW).unwrap();
    assert!(
        token.is_none(),
        "a worker's capability comes from the engine that launched it"
    );
}

#[test]
fn a_loops_conversation_is_given_nothing() {
    let swarm = swarm();
    swarm
        .store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "INSERT INTO loops(id,user_id,organization_id,repository_id,slug,name,goal,created_at_ms,updated_at_ms)
               VALUES('loop-1','user-1','','repo-1','nightly','Nightly','Keep CI green',1,1);
             UPDATE threads SET loop_id='loop-1' WHERE id='thread-1';",
        )
        .unwrap();
    let token =
        issue_resume_capability(&swarm.store, "user-1", "thread-1", "conversation-1", NOW).unwrap();
    assert!(token.is_none(), "a Loop's capability comes from the Loop");
}

#[test]
fn issuing_again_revokes_the_earlier_secret() {
    let swarm = swarm();
    let first = issue_resume_capability(&swarm.store, "user-1", "thread-1", "conversation-1", NOW)
        .unwrap()
        .unwrap();
    let second = issue_resume_capability(&swarm.store, "user-1", "thread-1", "conversation-1", NOW)
        .unwrap()
        .unwrap();
    assert!(
        verified(&swarm.store, &first).is_none(),
        "why a live process must not be re-issued"
    );
    assert!(verified(&swarm.store, &second).is_some());
}

fn runtime_for(store: Arc<Store>) -> (Arc<HarnessHostRuntime>, tempfile::TempDir) {
    let temporary = tempfile::tempdir().unwrap();
    let runtime = Arc::new(HarnessHostRuntime::new(
        store,
        temporary.path().join("artifacts"),
        None,
        "test".into(),
    ));
    (runtime, temporary)
}

#[tokio::test]
async fn a_chat_with_no_attached_process_is_issued_a_capability() {
    let swarm = swarm();
    let (runtime, _temporary) = runtime_for(swarm.store.clone());
    let token = prepare_resume_capability(
        &runtime,
        "user-1",
        "thread-1",
        "conversation-1",
        "codex",
        false,
    )
    .await
    .unwrap()
    .expect("nothing is attached, so the new process needs its own");
    assert!(verified(&swarm.store, &token).is_some());
}

#[tokio::test]
async fn an_agent_without_exec_tools_and_a_plan_chat_are_given_nothing() {
    let swarm = swarm();
    let (runtime, _temporary) = runtime_for(swarm.store.clone());
    let unsupported = prepare_resume_capability(
        &runtime,
        "user-1",
        "thread-1",
        "conversation-1",
        "unsupported_vendor",
        false,
    )
    .await
    .unwrap();
    let planning = prepare_resume_capability(
        &runtime,
        "user-1",
        "thread-1",
        "conversation-1",
        "codex",
        true,
    )
    .await
    .unwrap();
    assert!(unsupported.is_none() && planning.is_none());
}

#[tokio::test]
async fn nothing_is_issued_while_the_host_is_still_starting() {
    let swarm = swarm();
    let (runtime, _temporary) = runtime_for(swarm.store.clone());
    *runtime.state.lock().unwrap() = RuntimeState::Starting;
    let outcome = prepare_resume_capability(
        &runtime,
        "user-1",
        "thread-1",
        "conversation-1",
        "codex",
        false,
    )
    .await;
    assert!(
        outcome.is_err(),
        "a live process might hold the capability this would revoke"
    );
    let issued: i64 = swarm
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT COUNT(*) FROM mcp_conversation_capabilities",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(issued, 0);
}

fn attach(runtime: &HarnessHostRuntime, user_id: &str, session_id: &str) {
    *runtime.state.lock().unwrap() = RuntimeState::Running {
        user_id: user_id.into(),
        bridge: crate::harness_host::bridge::bridge_with_attached_session(session_id),
    };
}

async fn resume_capability(runtime: &HarnessHostRuntime) -> Option<String> {
    prepare_resume_capability(
        runtime,
        "user-1",
        "thread-1",
        "conversation-1",
        "codex",
        false,
    )
    .await
    .unwrap()
}

#[tokio::test]
async fn a_chat_whose_process_is_still_attached_keeps_the_capability_it_holds() {
    let swarm = swarm();
    let held = issue_resume_capability(&swarm.store, "user-1", "thread-1", "conversation-1", NOW)
        .unwrap()
        .unwrap();
    let (runtime, _temporary) = runtime_for(swarm.store.clone());
    attach(&runtime, "user-1", "conversation-1");
    assert_eq!(resume_capability(&runtime).await, None);
    assert!(
        verified(&swarm.store, &held).is_some(),
        "issuing another would have revoked the secret the live process holds"
    );
}

#[tokio::test]
async fn another_chats_attached_process_does_not_block_this_chat() {
    let swarm = swarm();
    let (runtime, _temporary) = runtime_for(swarm.store.clone());
    attach(&runtime, "user-1", "conversation-2");
    let token = resume_capability(&runtime)
        .await
        .expect("this chat is not attached");
    assert!(verified(&swarm.store, &token).is_some());
}

#[tokio::test]
async fn a_process_attached_for_a_different_person_does_not_block_this_chat() {
    let swarm = swarm();
    let (runtime, _temporary) = runtime_for(swarm.store.clone());
    attach(&runtime, "user-2", "conversation-1");
    assert!(resume_capability(&runtime).await.is_some());
}

#[tokio::test]
async fn a_chat_the_idle_reaper_retired_is_given_a_capability_when_it_comes_back() {
    // The reaper closes an idle session and then forgets it. From then on the chat has no
    // attached process, so the person's next message reattaches it and it needs its own.
    let swarm = swarm();
    let (runtime, _temporary) = runtime_for(swarm.store.clone());
    let bridge = crate::harness_host::bridge::bridge_with_attached_session("conversation-1");
    *runtime.state.lock().unwrap() = RuntimeState::Running {
        user_id: "user-1".into(),
        bridge: bridge.clone(),
    };
    assert_eq!(
        resume_capability(&runtime).await,
        None,
        "attached until retired"
    );
    bridge.forget_session("conversation-1");
    let token = resume_capability(&runtime)
        .await
        .expect("retired, so reattached");
    assert!(verified(&swarm.store, &token).is_some());
}
