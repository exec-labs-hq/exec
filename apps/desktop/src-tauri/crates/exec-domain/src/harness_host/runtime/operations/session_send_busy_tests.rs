//! A chat that is working takes one request at a time, and the second is refused before it is saved.
//!
//! Each test names the wrong outcome it prevents: a refused request left behind as a failed turn, a
//! stuck chat that never accepts another message, or two requests racing into one chat.
use super::session_send_request_tests::{
    complete_first_turn, fixture, host_finishes_the_turn, input, send, Fixture,
};
use std::sync::atomic::Ordering;

fn chat_without_request_id() -> super::session_send::SessionSendInput {
    let mut next = input();
    next.request_id = None;
    next
}

fn rows(f: &Fixture) -> (i64, i64) {
    f.runtime
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT (SELECT COUNT(*) FROM conversation_items WHERE kind='user_message'),
                    (SELECT COUNT(*) FROM conversation_turns)",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap()
}

// Wrong outcome: the second request used to be saved, refused by the Host, and left as a failed turn
// with "output missing" under the working one.
#[tokio::test]
async fn a_second_request_to_a_working_chat_is_refused_before_anything_is_saved() {
    let f = fixture(false);
    send(&f, chat_without_request_id()).await.unwrap();

    let refused = send(&f, chat_without_request_id()).await.unwrap_err();

    assert_eq!(refused.code, "conversation_busy");
    assert_eq!(rows(&f), (1, 1), "the refused request left no turn behind");
    assert_eq!(f.count.load(Ordering::SeqCst), 1, "the agent never saw it");
}

// Wrong outcome: a chat that stays "busy" after its turn ended would refuse every later message.
#[tokio::test]
async fn the_next_request_is_accepted_once_the_turn_has_ended() {
    let f = fixture(false);
    send(&f, chat_without_request_id()).await.unwrap();
    host_finishes_the_turn(&f);

    send(&f, chat_without_request_id()).await.unwrap();

    assert_eq!(rows(&f), (2, 2));
}

// Wrong outcome: after an app restart the ledger still shows an open turn that nothing is running.
// Refusing on that would lock the chat forever, so only a turn the Host is running blocks a request.
#[tokio::test]
async fn a_turn_left_open_by_an_earlier_run_does_not_block_the_chat() {
    let f = fixture(false);
    send(&f, chat_without_request_id()).await.unwrap();
    host_finishes_the_turn(&f); // the ledger turn is still open: no completion was recorded

    assert!(send(&f, chat_without_request_id()).await.is_ok());
}

// Wrong outcome: a failed send that keeps its claim leaves the chat busy with no turn running.
#[tokio::test]
async fn a_send_that_fails_does_not_leave_the_chat_busy() {
    let f = fixture(true);
    assert!(send(&f, chat_without_request_id()).await.is_err());

    assert!(send(&f, chat_without_request_id()).await.is_ok());
}

// Wrong outcome: two requests arriving together both pass a "not busy" check and both reach the agent.
#[tokio::test]
async fn two_requests_arriving_together_start_exactly_one_turn() {
    let f = fixture(false);
    let (first, second) = tokio::join!(
        send(&f, chat_without_request_id()),
        send(&f, chat_without_request_id())
    );

    let results = [first, second];
    assert_eq!(results.iter().filter(|result| result.is_ok()).count(), 1);
    let refused = results.into_iter().find_map(Result::err).unwrap();
    assert_eq!(refused.code, "conversation_busy");
    assert_eq!(rows(&f), (1, 1));
    assert_eq!(f.count.load(Ordering::SeqCst), 1);
}

// Wrong outcome: the voice says "working" for a chat the busy guard would accept a new request into, or
// the other way round. Both read the Host's own record of running turns, so they cannot disagree.
#[tokio::test]
async fn the_status_agrees_with_the_busy_guard_about_what_is_running() {
    use crate::store::ledger::DigestState;
    let f = fixture(false);
    send(&f, chat_without_request_id()).await.unwrap();
    let state = |f: &Fixture| {
        let runtime = f.runtime.clone();
        async move {
            super::conversations::harness_voice_task_digest(runtime, "user-1".into(), None)
                .await
                .unwrap()
                .tasks[0]
                .state
        }
    };

    assert_eq!(state(&f).await, DigestState::Working);
    assert_eq!(
        send(&f, chat_without_request_id()).await.unwrap_err().code,
        "conversation_busy"
    );

    host_finishes_the_turn(&f);
    assert_eq!(state(&f).await, DigestState::Unknown);
    assert!(send(&f, chat_without_request_id()).await.is_ok());
}

// Wrong outcome: the Host clears its record of a turn just after the ledger commits the turn's end. A send
// that lands in that gap was refused as busy, and the orchestration engine treats a refused prompt as
// permanent, so a swarm worker's next prompt was lost. A turn the ledger has settled is over.
#[tokio::test]
async fn a_turn_the_ledger_has_settled_is_not_busy_even_before_the_host_forgets_it() {
    let f = fixture(false);
    send(&f, chat_without_request_id()).await.unwrap();
    complete_first_turn(&f); // the ledger says the turn ended; the Host has not cleared its record yet

    assert!(send(&f, chat_without_request_id()).await.is_ok());
}
