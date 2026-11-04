//! A full Host defers personal initial delivery; it never closes the conversation or drops effort.
use super::{fixture, Fixture, HarnessResponse, ManagedExecutor};
use exec_domain::harness_host::protocol::{HarnessFailure, HarnessFailureCode};
use exec_domain::harness_host::runtime::test_support::{
    install_scripted_peer, install_scripted_peer_with_efforts,
};
use exec_domain::store::ledger::BindNativeSession;

fn full() -> Result<HarnessResponse, HarnessFailure> {
    Err(HarnessFailure {
        code: HarnessFailureCode::CapacityExhausted,
        message: "full".into(),
        retryable: true,
    })
}

fn deliver(f: &Fixture) -> Result<(), super::super::ExecutorError> {
    f.native
        .deliver_prompt(&f.cid, "Inspect the document", fixture::NOW + 5)
}

fn ops(f: &Fixture) -> Vec<String> {
    f.operations
        .lock()
        .unwrap()
        .iter()
        .map(|r| r.1.clone())
        .collect()
}

fn efforts(f: &Fixture) -> Option<String> {
    f.native.efforts.lock().unwrap().get(&f.cid).cloned()
}

fn script(f: &mut Fixture, responses: Vec<Result<HarnessResponse, HarnessFailure>>) {
    f.operations = install_scripted_peer(&f.runtime, "user-1", responses).1;
}

fn assert_open_and_same(f: &Fixture) {
    let (attempt, conversation, _, _) = f.state();
    assert_eq!(attempt, "running");
    assert!(
        conversation != "closed" && conversation != "failed",
        "capacity must not end the conversation: {conversation}"
    );
    let (worker, generation): (String, i64) =
        f.h.store
            .lock_connection()
            .unwrap()
            .query_row(
                "SELECT id,current_generation FROM orchestration_workers WHERE id=?1",
                [&f.worker],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
    assert_eq!((worker, generation), (f.worker.clone(), 1));
}

fn detach(f: &Fixture) {
    f.h.store
        .bind_native_session(BindNativeSession {
            user_id: "user-1",
            conversation_id: &f.cid,
            native_session_id: Some("native-initial"),
            selected_model_id: None,
            adapter_version: Some("test"),
            binding_generation: 1,
            terminal_assistant_contract: "required",
            native_reconciliation: "full",
            now: fixture::NOW / 1000,
        })
        .unwrap();
}

fn seed_effort(f: &Fixture) {
    f.native
        .efforts
        .lock()
        .unwrap()
        .insert(f.cid.clone(), "high".into());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn personal_create_capacity_nack_keeps_effort_and_the_next_delivery_sends_once() {
    let mut f = Fixture::new(true, false);
    seed_effort(&f);
    let responses = vec![full(), Ok(f.ready()), Ok(f.ack())];
    script(&mut f, responses);
    let first = tokio::task::block_in_place(|| deliver(&f)).unwrap_err();
    assert!(first.is_capacity_wait(), "{first:?}");
    assert_open_and_same(&f);
    assert_eq!(efforts(&f).as_deref(), Some("high"));
    assert_eq!(ops(&f), ["session.create"]);
    f.native.bind_token(&f.cid, Some("regranted"));
    tokio::task::block_in_place(|| deliver(&f)).unwrap();
    assert_eq!(
        ops(&f),
        ["session.create", "session.create", "session.send"]
    );
    assert_eq!(efforts(&f), None, "an accepted send consumes the effort");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn detached_personal_wake_resumes_then_capacity_nack_keeps_chat_open_and_retries_with_effort()
{
    let mut f = Fixture::new(true, false);
    detach(&f);
    seed_effort(&f);
    let responses = vec![full(), Ok(f.ready()), Ok(f.ack())];
    let responses = responses.into_iter().collect();
    let (operations, sent_efforts) =
        install_scripted_peer_with_efforts(&f.runtime, "user-1", responses);
    f.operations = operations;
    let first = tokio::task::block_in_place(|| deliver(&f)).unwrap_err();
    assert!(first.is_capacity_wait(), "{first:?}");
    assert_eq!(ops(&f), ["session.resume"], "resume precedes any send");
    assert_open_and_same(&f);
    assert_eq!(f.state().2, 0, "no prompt turn was recorded");
    assert_eq!(efforts(&f).as_deref(), Some("high"));
    assert!(f.native.tokens.lock().unwrap().is_empty());
    tokio::task::block_in_place(|| deliver(&f)).unwrap();
    assert_eq!(
        ops(&f),
        ["session.resume", "session.resume", "session.send"]
    );
    assert_eq!(f.state().2, 1);
    assert_eq!(
        *sent_efforts.lock().unwrap(),
        [Some("high".to_string())],
        "the one real send carries the chosen effort"
    );
    assert_open_and_same(&f);
    assert_eq!(efforts(&f), None);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn stop_intent_during_pending_resume_prevents_send() {
    let mut f = Fixture::new(true, true);
    detach(&f);
    let responses = vec![f.ready(), f.ack()].into_iter().map(Ok).collect();
    script(&mut f, responses);
    let (native, cid) = (f.native.clone(), f.cid.clone());
    let delivering = tokio::task::spawn_blocking(move || {
        native.deliver_prompt(&cid, "Inspect the document", fixture::NOW + 5)
    });
    f.entered
        .recv_timeout(std::time::Duration::from_secs(2))
        .unwrap();
    f.intent();
    f.release.send(()).unwrap();
    assert!(delivering.await.unwrap().is_err());
    assert!(
        !ops(&f).iter().any(|op| op == "session.send"),
        "{:?}",
        ops(&f)
    );
    assert_eq!(f.state().2, 0);
}
