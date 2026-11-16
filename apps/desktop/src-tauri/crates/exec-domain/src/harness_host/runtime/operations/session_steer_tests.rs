//! An idea offered to running work reaches the agent only when the agent can take it, and never disturbs the turn.
//!
//! Each test names the wrong outcome it prevents: an idea reported delivered that the agent never got, a
//! refusal that stopped the work, or an idea sent to a chat with nothing running.
use super::session_send_fixture::{fixture_scripted, Fixture};
use super::session_send_request_tests::{input, send};
use super::session_steer::{harness_session_steer, SteerResult};
use crate::harness_host::protocol::{HarnessFailure, HarnessFailureCode};
use crate::harness_host::runtime::{
    HarnessResponse, ServiceError, HARNESS_PERSISTENCE_FAILURE, HARNESS_RESYNCHRONISE,
};
use std::sync::atomic::Ordering;

fn injected(delivered: bool, reason: Option<&str>) -> HarnessResponse {
    HarnessResponse::SessionInjectedResult(
        serde_json::from_value(serde_json::json!({
            "op": "session.injected",
            "sessionId": "conversation-1",
            "injected": delivered,
            "delivered": delivered,
            "reason": reason,
        }))
        .unwrap(),
    )
}

/// A chat whose Host takes one send, then answers the steer with `answer`.
fn working_chat(answer: HarnessResponse) -> Fixture {
    fixture_scripted(|ack| vec![ack(), Ok(answer)])
}

async fn steer(f: &Fixture, text: &str) -> Result<SteerResult, ServiceError> {
    harness_session_steer(
        f.runtime.clone(),
        "user-1".into(),
        "conversation-1".into(),
        text.into(),
    )
    .await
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

// Wrong outcome: the idea reaches the agent but is missing from the chat, or it opens a second turn.
#[tokio::test]
async fn a_delivered_idea_joins_the_running_turn_and_is_kept_in_the_chat() {
    let f = working_chat(injected(true, None));
    send(&f, input()).await.unwrap();

    let result = steer(&f, "  Focus on login only.  ").await.unwrap();

    assert_eq!(
        result,
        SteerResult {
            delivered: true,
            reason: None
        }
    );
    assert_eq!(rows(&f), (2, 1), "one more message in the same turn");
}

// Wrong outcome: a harness that cannot take input mid-turn is told it was delivered, or its work is stopped.
#[tokio::test]
async fn a_harness_that_cannot_take_input_mid_turn_is_refused_and_keeps_working() {
    let f = working_chat(injected(false, Some("unsupported")));
    send(&f, input()).await.unwrap();

    let result = steer(&f, "Focus on login only.").await.unwrap();

    assert_eq!(
        result,
        SteerResult {
            delivered: false,
            reason: Some("unsupported")
        }
    );
    assert_eq!(
        rows(&f),
        (1, 1),
        "nothing was recorded for an idea the agent never got"
    );
}

// Wrong outcome: an idea meant for a turn that ended lands in nothing but is reported delivered.
#[tokio::test]
async fn a_turn_that_moved_on_is_reported_as_nothing_running() {
    for reason in ["turn_mismatch", "no_active_turn"] {
        let f = working_chat(injected(false, Some(reason)));
        send(&f, input()).await.unwrap();

        let result = steer(&f, "Focus on login only.").await.unwrap();

        assert_eq!(
            result,
            SteerResult {
                delivered: false,
                reason: Some("no_active_turn")
            },
            "{reason}"
        );
    }
}

// Wrong outcome: an idea sent to a chat that has no turn asks the Host to inject into nothing.
#[tokio::test]
async fn a_chat_with_nothing_running_never_reaches_the_host() {
    let f = working_chat(injected(true, None));

    let result = steer(&f, "Focus on login only.").await.unwrap();

    assert_eq!(
        result,
        SteerResult {
            delivered: false,
            reason: Some("no_active_turn")
        }
    );
    assert_eq!(f.count.load(Ordering::SeqCst), 0);
}

// Wrong outcome: an empty or runaway idea is forwarded to the agent.
#[tokio::test]
async fn an_empty_idea_is_refused_before_anything_happens() {
    let f = working_chat(injected(true, None));
    send(&f, input()).await.unwrap();

    for text in ["", "   \n"] {
        assert_eq!(steer(&f, text).await.unwrap_err().code, "invalid_steer");
    }
    assert_eq!(
        f.count.load(Ordering::SeqCst),
        1,
        "only the original send reached the Host"
    );
}

// Wrong outcome: the ledger stores the steered message, but an open chat never reloads it.
#[tokio::test]
async fn a_delivered_idea_tells_open_chats_to_resynchronise() {
    let f = working_chat(injected(true, None));
    send(&f, input()).await.unwrap();
    f.events.lock().unwrap().clear();

    let result = steer(&f, "Focus on login only.").await.unwrap();

    assert_eq!(
        result,
        SteerResult {
            delivered: true,
            reason: None,
        }
    );
    let emitted = f.events.lock().unwrap().clone();
    assert_eq!(
        emitted,
        vec![(
            HARNESS_RESYNCHRONISE.to_owned(),
            serde_json::json!("conversation-1"),
        )]
    );
}

// Wrong outcome: SQLite fails after delivery and the fault is silently swallowed.
#[tokio::test]
async fn a_ledger_failure_after_delivery_reports_persistence_failure_without_denying_delivery() {
    let f = working_chat(injected(true, None));
    send(&f, input()).await.unwrap();
    let open_turn_id = f
        .runtime
        .store
        .latest_open_turn_id("conversation-1")
        .unwrap()
        .unwrap();
    f.runtime
        .store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "CREATE TRIGGER fail_steer_item BEFORE INSERT ON conversation_items \
             BEGIN SELECT RAISE(ABORT, 'simulated write fault'); END;",
        )
        .unwrap();
    f.events.lock().unwrap().clear();

    let result = steer(&f, "Focus on login only.").await.unwrap();

    assert_eq!(
        result,
        SteerResult {
            delivered: true,
            reason: None,
        }
    );
    assert_eq!(f.runtime.diagnostics.snapshot().persistence_failures, 1);
    let emitted = f.events.lock().unwrap().clone();
    assert_eq!(
        emitted,
        vec![(
            HARNESS_PERSISTENCE_FAILURE.to_owned(),
            serde_json::json!({
                "conversationId": "conversation-1",
                "execTurnId": open_turn_id,
                "category": "steer_persistence",
                "scope": "turn",
            }),
        )]
    );
}

// Wrong outcome: a turn row is still open locally when the Host already lost the session, and steer errors instead of refusing cleanly.
#[tokio::test]
async fn a_session_unknown_to_the_host_is_reported_as_nothing_running() {
    let f = fixture_scripted(|ack| {
        vec![
            ack(),
            Err(HarnessFailure {
                code: HarnessFailureCode::UnknownSession,
                message: "Session is no longer bound.".into(),
                retryable: false,
            }),
        ]
    });
    send(&f, input()).await.unwrap();

    let result = steer(&f, "Focus on login only.").await.unwrap();

    assert_eq!(
        result,
        SteerResult {
            delivered: false,
            reason: Some("no_active_turn"),
        }
    );
    assert_eq!(rows(&f), (1, 1));
}

// Wrong outcome: a boundary-only harness queues a second native turn whose output loses turn correlation.
#[tokio::test]
async fn a_boundary_only_harness_is_refused_before_queuing_a_second_native_turn() {
    let f = working_chat(injected(true, None));
    send(&f, input()).await.unwrap();
    f.runtime
        .store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE conversations SET harness_id = 'claude_code' WHERE id = 'conversation-1'",
            [],
        )
        .unwrap();

    let result = steer(&f, "Also check login.").await.unwrap();

    assert_eq!(
        result,
        SteerResult {
            delivered: false,
            reason: Some("unsupported"),
        }
    );
    assert_eq!(
        f.count.load(Ordering::SeqCst),
        1,
        "only the original send reached the Host"
    );
    assert_eq!(rows(&f), (1, 1));
}
