use super::*;
use std::time::Duration;

#[test]
fn hands_free_speaking_to_thinking_preserves_drawing_until_turn_settles() {
    let mut r = ReaderState::default();
    let (t0, t1, t2, t3) = (
        Instant::now(),
        Instant::now() + Duration::from_millis(50),
        Instant::now() + Duration::from_millis(120),
        Instant::now() + Duration::from_millis(250),
    );
    assert_eq!(
        r.observe_session(SessionState::HandsfreeLocked, t0)
            .retire_drawing_before,
        None
    );
    assert_eq!(
        r.observe_session(SessionState::Thinking, t1)
            .retire_drawing_before,
        None
    );
    assert_eq!(
        r.observe_session(SessionState::Speaking, t2)
            .retire_drawing_before,
        None
    );
    assert_eq!(
        r.observe_session(SessionState::Thinking, t3)
            .retire_drawing_before,
        None
    );
    assert_eq!(
        r.observe_session(SessionState::Acting, t3)
            .retire_drawing_before,
        None
    );
    assert_eq!(
        r.observe_session(SessionState::HandsfreeLocked, t3)
            .retire_drawing_before,
        Some(t1)
    );
}

#[test]
fn ptt_and_barged_in_turns_retire_drawings_and_non_idle_cancels_dictation() {
    let mut r = ReaderState::default();
    let (t0, t1, t2) = (
        Instant::now(),
        Instant::now() + Duration::from_millis(40),
        Instant::now() + Duration::from_millis(90),
    );
    assert!(
        r.observe_session(SessionState::PttCapture, t0)
            .cancel_dictation
    );
    assert_eq!(
        r.observe_session(SessionState::Thinking, t1)
            .retire_drawing_before,
        None
    );
    assert_eq!(
        r.observe_session(SessionState::Speaking, t2)
            .retire_drawing_before,
        None
    );
    assert_eq!(
        r.observe_session(SessionState::OnCall, t2)
            .retire_drawing_before,
        Some(t1)
    );
    assert_eq!(
        r.observe_session(SessionState::Thinking, t2)
            .retire_drawing_before,
        None
    );
    assert_eq!(
        r.observe_session(SessionState::HandsfreeLocked, t2)
            .retire_drawing_before,
        Some(t2)
    );
    assert!(!r.observe_session(SessionState::Idle, t2).cancel_dictation);
}
