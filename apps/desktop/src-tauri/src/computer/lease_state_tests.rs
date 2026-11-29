//! How `ComputerState` applies the lease: ownership, reclaiming, and releasing.

use std::time::Duration;

use super::super::state::ComputerState;
use super::*;

fn later(from: Instant, seconds: u64) -> Instant {
    from + Duration::from_secs(seconds)
}

fn opened_by(session: &str, at: Instant) -> ComputerState {
    let state = ComputerState::default();
    state
        .start_session(state.revision(), "Keynote".into(), session, at)
        .unwrap();
    state
}

fn request_turn(state: &ComputerState, session: &str, now: Instant) -> Turn {
    state.request_turn(session, now, state.person_closes()).0
}

#[test]
fn only_the_session_that_opened_an_application_may_drive_it() {
    let t0 = Instant::now();
    let state = opened_by("a", t0);
    assert!(state.may_drive("a", t0));
    assert!(!state.may_drive("b", t0));
}

#[test]
fn with_nothing_open_there_is_nothing_to_refuse() {
    assert!(ComputerState::default().may_drive("b", Instant::now()));
}

#[test]
fn a_waiter_gets_a_clean_session_once_the_owner_is_gone() {
    let t0 = Instant::now();
    let state = opened_by("a", t0);
    assert_eq!(request_turn(&state, "b", t0), Turn::Wait);
    let before = state.revision();
    state.release_session("a");
    assert_eq!(request_turn(&state, "b", t0), Turn::Granted);
    assert!(
        !state.is_active(),
        "the old application is no longer the session"
    );
    assert!(
        !state.is_current(before),
        "an action begun for the old owner is stale"
    );
}

#[test]
fn an_idle_owner_loses_the_slot_to_a_waiter() {
    let t0 = Instant::now();
    let state = opened_by("a", t0);
    assert_eq!(request_turn(&state, "b", later(t0, 61)), Turn::Granted);
    assert!(!state.is_active());
}

#[test]
fn the_person_taking_over_keeps_the_slot_however_long_it_takes() {
    let t0 = Instant::now();
    let state = opened_by("a", t0);
    state.take_over();
    assert_eq!(request_turn(&state, "b", later(t0, 600)), Turn::Wait);
    assert!(state.is_active());
}

#[test]
fn closing_by_the_person_leaves_no_owner_and_is_counted() {
    let t0 = Instant::now();
    let state = opened_by("a", t0);
    let closes = state.person_closes();
    state.end_session();
    assert_eq!(state.person_closes(), closes + 1);
    assert_eq!(request_turn(&state, "b", t0), Turn::Granted);
}

#[test]
fn closing_discards_previously_queued_agents_before_a_fresh_open() {
    let t0 = Instant::now();
    let state = opened_by("a", t0);
    let closes = state.person_closes();
    assert_eq!(state.request_turn("b", t0, closes).0, Turn::Wait);
    state.end_session();
    assert_eq!(state.request_turn("b", t0, closes).0, Turn::ClosedByPerson);
    assert_eq!(request_turn(&state, "new", t0), Turn::Granted);
}

#[test]
fn an_ended_connection_releases_every_session() {
    let t0 = Instant::now();
    let state = opened_by("a", t0);
    assert_eq!(request_turn(&state, "b", t0), Turn::Wait);
    state.release_all_sessions();
    assert_eq!(request_turn(&state, "c", t0), Turn::Granted);
}
