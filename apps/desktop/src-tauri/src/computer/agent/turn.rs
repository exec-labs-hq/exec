//! Taking a turn at Computer use: wait briefly behind another agent, never forever.
//!
//! A waiting `computer_open` holds one of the app's few tool workers, so the wait is
//! short, the line is bounded (`lease::MAX_WAITERS`), and the answer after it says
//! plainly what to do instead of leaving the agent to retry in a loop.

use std::time::{Duration, Instant};

use exec_mcp_protocol::tool::{ErrorCode, ToolError};
use serde_json::json;

use super::super::lease::Turn;
use super::super::state::ComputerState;

/// Well inside `computer_open`'s 45 s deadline, which also covers launching the app.
const WAIT_LIMIT: Duration = Duration::from_secs(20);
const POLL: Duration = Duration::from_millis(100);

const BUSY: &str = "Another agent is using Computer use. Do other work and try computer_open \
    again later; do not retry in a loop.";

pub(super) fn at_capacity() -> ToolError {
    ToolError::new(ErrorCode::Busy, BUSY).with_details(json!({
        "resource": "computer_surface",
        "scope": "global",
        "active": 1,
        "limit": 1,
        "recovery": "Do other work, then call computer_open once more. Computer use frees up when the other agent finishes or goes quiet.",
    }))
}

/// A call that reached an application another agent opened.
pub(super) fn not_yours() -> ToolError {
    ToolError::new(
        ErrorCode::NotAllowed,
        "Another agent is using Computer use, so nothing was done. Call computer_open to wait for your turn.",
    )
}

fn already_yours() -> ToolError {
    ToolError::new(
        ErrorCode::NotAllowed,
        "You already have Computer use open. Continue with computer_frame, computer_click, computer_type, or computer_key.",
    )
}

fn closed_by_person() -> ToolError {
    ToolError::new(
        ErrorCode::NotAllowed,
        "The person closed Computer use. Do not reopen it; tell them in the chat instead.",
    )
}

/// Return once the slot is `session`'s to open, or say why it is not.
pub(super) fn await_turn(state: &ComputerState, session: &str) -> Result<u64, ToolError> {
    wait_for_turn(state, session, WAIT_LIMIT, POLL)
}

fn wait_for_turn(
    state: &ComputerState,
    session: &str,
    limit: Duration,
    poll: Duration,
) -> Result<u64, ToolError> {
    wait_for_turn_with(state, session, limit, |closes, remaining| {
        state.wait_for_close(closes, poll.min(remaining));
    })
}

fn wait_for_turn_with(
    state: &ComputerState,
    session: &str,
    limit: Duration,
    wait: impl Fn(u64, Duration),
) -> Result<u64, ToolError> {
    let closes = state.person_closes();
    let deadline = Instant::now() + limit;
    loop {
        if let Err(error) = crate::mcp_effect::check() {
            state.stop_waiting(session);
            return Err(ToolError::new(ErrorCode::NotAllowed, error.message));
        }
        let now = Instant::now();
        let (turn, revision) = state.request_turn(session, now, closes);
        match turn {
            Turn::Granted => return Ok(revision),
            Turn::ClosedByPerson => return Err(closed_by_person()),
            Turn::AlreadyYours => return Err(already_yours()),
            Turn::Full => return Err(at_capacity()),
            Turn::Wait if now >= deadline => {
                state.stop_waiting(session);
                return Err(at_capacity());
            }
            Turn::Wait => wait(closes, deadline.saturating_duration_since(now)),
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{mpsc, Arc};
    use std::thread;

    use super::*;

    const SHORT: Duration = Duration::from_millis(60);
    const POLL_FAST: Duration = Duration::from_millis(2);

    fn opened_by(session: &str) -> Arc<ComputerState> {
        let state = Arc::new(ComputerState::default());
        state
            .start_session(state.revision(), "Keynote".into(), session, Instant::now())
            .unwrap();
        state
    }

    #[test]
    fn a_free_slot_is_taken_without_waiting() {
        let state = ComputerState::default();
        assert!(wait_for_turn(&state, "a", SHORT, POLL_FAST).is_ok());
    }

    #[test]
    fn a_busy_slot_ends_in_a_plain_busy_answer_and_leaves_the_line() {
        let state = opened_by("a");
        let error = wait_for_turn(&state, "b", SHORT, POLL_FAST).unwrap_err();
        assert_eq!(error.code, ErrorCode::Busy);
        assert!(error.code.retryable());
        // b gave up its place, so c is not stuck behind it once a leaves.
        state.release_session("a");
        assert!(wait_for_turn(&state, "c", SHORT, POLL_FAST).is_ok());
    }

    #[test]
    fn a_waiter_gets_the_slot_when_the_owner_goes_away() {
        let state = opened_by("a");
        let waiter = {
            let state = state.clone();
            thread::spawn(move || wait_for_turn(&state, "b", Duration::from_secs(5), POLL_FAST))
        };
        thread::sleep(Duration::from_millis(30));
        state.release_session("a");
        assert!(waiter.join().unwrap().is_ok());
    }

    #[test]
    fn the_owner_is_told_it_already_has_computer_use() {
        let state = opened_by("a");
        let error = wait_for_turn(&state, "a", SHORT, POLL_FAST).unwrap_err();
        assert_eq!(error.code, ErrorCode::NotAllowed);
        assert!(error.message.contains("already have"));
    }

    #[test]
    fn the_person_closing_stops_the_wait_instead_of_handing_over_the_slot() {
        let state = opened_by("a");
        let (waiting, queued) = mpsc::sync_channel(1);
        let waiter = {
            let state = state.clone();
            thread::spawn(move || {
                wait_for_turn_with(&state, "b", Duration::from_secs(5), |closes, remaining| {
                    let _ = waiting.try_send(());
                    state.wait_for_close(closes, remaining);
                })
            })
        };
        queued.recv_timeout(Duration::from_secs(2)).unwrap();
        state.end_session();
        let error = waiter.join().unwrap().unwrap_err();
        assert!(error.message.contains("The person closed"));
    }

    #[test]
    fn the_busy_answer_names_no_application_and_no_other_agent() {
        let error = at_capacity();
        assert!(!error.message.contains("Keynote"));
        assert_eq!(
            error.details.as_ref().and_then(|d| d.get("scope")),
            Some(&json!("global"))
        );
    }
}
