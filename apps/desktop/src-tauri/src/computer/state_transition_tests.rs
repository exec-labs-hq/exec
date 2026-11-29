use super::*;
#[test]
fn closing_during_open_prevents_session_commit() {
    let state = ComputerState::default();
    let opening = state.revision();
    state.end_session();
    assert!(state
        .start_session(opening, "Calculator".into(), "a", Instant::now())
        .is_err());
    assert!(!state.is_active());
}
#[test]
fn takeover_during_window_return_prevents_resume() {
    let state = ComputerState::default();
    state
        .start_session(state.revision(), "Calculator".into(), "a", Instant::now())
        .unwrap();
    let returning = state.take_over();
    state.take_over();
    assert!(state.resume(returning).is_err());
    assert!(state.is_taken_over());
}
#[test]
fn successful_open_and_return_invalidate_previous_revisions() {
    let state = ComputerState::default();
    let opening = state.revision();
    state
        .start_session(opening, "Calculator".into(), "a", Instant::now())
        .unwrap();
    assert!(!state.is_current(opening));
    let takeover = state.take_over();
    state.resume(takeover).unwrap();
    assert!(!state.is_current(takeover));
    assert!(state.input_refusal_for(state.revision()).is_none());
}
