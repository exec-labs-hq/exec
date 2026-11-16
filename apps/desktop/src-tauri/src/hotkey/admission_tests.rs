use super::*;

fn focused(bundle_id: &str) -> Option<FocusedApp> {
    Some(FocusedApp {
        bundle_id: bundle_id.into(),
        window_title: "Project chat".into(),
        is_terminal: false,
        is_editor: false,
    })
}

#[test]
fn voice_key_admission_accepts_the_console_as_well_as_other_ordinary_apps() {
    let press = VoiceKeyTracker::default().begin(&focused("com.exec.app"));
    assert!(
        press.is_some(),
        "The Console has no separate keyboard handler: native admission must work there."
    );
    assert!(VoiceKeyTracker::default()
        .begin(&focused("com.apple.Terminal"))
        .is_some());
}

#[test]
fn voice_key_admission_preserves_sensitive_context_suppression() {
    assert!(VoiceKeyTracker::default()
        .begin(&focused("com.1password.1password"))
        .is_none());
}

#[test]
fn voice_key_admission_an_old_permission_denial_cannot_cancel_the_next_hold() {
    let mut tracker = VoiceKeyTracker::default();
    let old = tracker.begin(&None).unwrap();
    assert!(!tracker.release());
    let current = tracker.begin(&None).unwrap();
    assert!(!tracker.complete(old, false));
    assert!(
        tracker.complete(current, true),
        "The newer held press still owns its permission check."
    );
    assert!(tracker.release());
}

#[test]
fn voice_key_admission_an_old_permission_grant_cannot_admit_the_next_hold() {
    let mut tracker = VoiceKeyTracker::default();
    let old = tracker.begin(&None).unwrap();
    tracker.release();
    let current = tracker.begin(&None).unwrap();
    assert!(!tracker.complete(old, true));
    assert!(tracker.complete(current, true));
    assert!(!tracker.complete(old, false));
    assert!(
        tracker.release(),
        "A stale result must not clear an active press either."
    );
}

#[test]
fn voice_key_admission_release_cancels_permission_and_duplicate_down_is_ignored() {
    let mut tracker = VoiceKeyTracker::default();
    let press = tracker.begin(&None).unwrap();
    assert!(tracker.begin(&None).is_none());
    assert!(!tracker.release());
    assert!(!tracker.complete(press, true));
    assert!(!tracker.release());
    let next = tracker.begin(&None).unwrap();
    assert!(tracker.complete(next, true));
    assert!(tracker.begin(&None).is_none());
    assert!(tracker.release());
    assert!(!tracker.release());
}

#[test]
fn voice_key_admission_only_an_admitted_hold_can_switch_to_hands_free() {
    let mut tracker = VoiceKeyTracker::default();
    assert!(!tracker.lock_in_hold(), "no hold yet");
    let press = tracker.begin(&None).unwrap();
    assert!(!tracker.lock_in_hold(), "still being admitted");
    assert!(tracker.complete(press, true));
    assert!(tracker.lock_in_hold());
    assert!(
        !tracker.lock_in_hold(),
        "a second Command press in the same hold must not switch it back"
    );
    assert!(tracker.take_locked(), "the release sees the switch");
    assert!(!tracker.take_locked(), "and only once");
}

#[test]
fn voice_key_admission_a_new_hold_or_escape_forgets_a_switch() {
    let mut tracker = VoiceKeyTracker::default();
    let press = tracker.begin(&None).unwrap();
    tracker.complete(press, true);
    tracker.lock_in_hold();
    tracker.release();
    tracker.begin(&None).unwrap();
    assert!(!tracker.take_locked(), "a later hold starts unlocked");
    tracker.cancel();
    assert!(!tracker.take_locked());
}
