use super::*;

#[test]
fn account_retirement_revokes_grants_frames_and_snapshots() {
    let state = TeachState::default();
    state
        .with(|grants, now| grants.begin("old-account-chat", now))
        .unwrap();
    let frame = state.insert_frame(
        7,
        DisplayRect {
            x: 0.0,
            y: 0.0,
            width: 100.0,
            height: 100.0,
        },
    );
    state.record_conversation_id(Some("old-account-chat".into()));
    let old_generation = state.generation();
    state.retire_content();
    assert!(state
        .with(|grants, now| grants.require("old-account-chat", now))
        .is_err());
    assert!(state.frame(&frame.id).is_none());
    assert_eq!(state.snapshot(), TeachSnapshot::default());
    assert!(state.generation() > old_generation);
}
