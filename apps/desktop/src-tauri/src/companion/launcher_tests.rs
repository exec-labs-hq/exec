use super::*;
use crate::companion::state::{CompanionAction, CompanionState};

#[test]
fn the_launcher_is_opt_in_and_can_start_only_while_idle() {
    let store = CompanionStore::default();
    assert!(!store.can_start_voice());
    store.set_launcher(true);
    assert!(store.can_start_voice());
    let live: CompanionState =
        serde_json::from_str(r#"{"sessionState":"listening","muted":false,"destination":"Tasks"}"#)
            .unwrap();
    store.set_state(Some(live));
    assert!(!store.can_start_voice());
    store.set_state(None);
    assert!(store.can_start_voice());
    store.set_launcher(false);
    assert!(!store.can_start_voice());
}

#[test]
fn the_start_action_uses_the_same_wire_spelling_as_the_console() {
    assert_eq!(
        serde_json::from_str::<CompanionAction>(r#""start_voice""#).unwrap(),
        CompanionAction::StartVoice
    );
    assert_eq!(
        serde_json::to_string(&CompanionAction::StartVoice).unwrap(),
        r#""start_voice""#
    );
}

#[test]
fn a_failed_state_commit_cannot_enable_an_idle_launcher() {
    let store = CompanionStore::default();
    let poisoned = std::panic::catch_unwind(|| {
        let _locked = store.state.lock().unwrap();
        panic!("simulate a failed presentation owner");
    });
    assert!(poisoned.is_err());
    let live: CompanionState =
        serde_json::from_str(r#"{"sessionState":"listening","muted":false,"destination":"Tasks"}"#)
            .unwrap();
    store.set_presentation(Some(live), true);
    assert!(
        !store.can_start_voice(),
        "a partial update must never admit a new call"
    );
}

#[test]
fn every_update_replaces_the_complete_presentation() {
    let store = CompanionStore::default();
    let live: CompanionState =
        serde_json::from_str(r#"{"sessionState":"listening","muted":false,"destination":"Tasks"}"#)
            .unwrap();
    for (state, launcher) in [
        (None, true),
        (Some(live.clone()), false),
        (Some(live), true),
        (None, false),
    ] {
        store.set_presentation(state.clone(), launcher);
        assert_eq!(store.presentation(), (state.clone(), launcher));
        assert_eq!(store.can_start_voice(), launcher && state.is_none());
    }
}

#[test]
fn moving_and_restarting_preserve_an_explicit_corner_independently_of_window_size() {
    use crate::companion::corner::Corner;
    let folder = crate::companion::saved::scratch("anchor-restart");
    let store = CompanionStore::default();
    store.attach(&folder);
    store.remember_anchor((-1500, 300), Corner::TopRight);
    store.remember_position((-1400, 400));
    store.save_position();
    let restored = CompanionStore::default();
    restored.attach(&folder);
    assert_eq!(restored.corner(), Some(Corner::TopRight));
    assert_eq!(restored.position(), Some((-1400, 400)));
}

#[test]
fn only_a_completed_snap_consumes_its_own_drag_revision() {
    let store = CompanionStore::default();
    store.launcher.user_moved.store(1, Ordering::Release);
    store.finish_move(1, false);
    assert!(
        store.user_moved(),
        "a deferred snap must retain drag intent"
    );
    store.launcher.user_moved.store(2, Ordering::Release);
    store.finish_move(1, true);
    assert!(
        store.user_moved(),
        "completing an old snap must not consume a newer drag"
    );
    store.finish_move(2, true);
    assert!(!store.user_moved());
}

#[test]
fn clearing_the_store_resets_both_live_state_and_idle_launcher() {
    let store = CompanionStore::default();
    let live: CompanionState =
        serde_json::from_str(r#"{"sessionState":"listening","muted":false,"destination":"Tasks"}"#)
            .unwrap();
    store.set_presentation(Some(live), true);
    let shown_before = store.latest_shown();

    store.clear();

    assert_eq!(store.presentation(), (None, false));
    assert!(!store.can_start_voice());
    assert!(store.latest_shown() > shown_before);
}
