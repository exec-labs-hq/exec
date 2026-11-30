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
    assert_eq!(tracker.complete(old, false), None);
    assert_eq!(
        tracker.complete(current, true),
        Some(VoiceKeyIntent::Hold),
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
    assert_eq!(tracker.complete(old, true), None);
    assert_eq!(tracker.complete(current, true), Some(VoiceKeyIntent::Hold));
    assert_eq!(tracker.complete(old, false), None);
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
    assert_eq!(tracker.complete(press, true), None);
    assert!(!tracker.release());
    let next = tracker.begin(&None).unwrap();
    assert_eq!(tracker.complete(next, true), Some(VoiceKeyIntent::Hold));
    assert!(tracker.begin(&None).is_none());
    assert!(tracker.release());
    assert!(!tracker.release());
}

#[test]
fn voice_key_admission_second_command_press_toggles_pending_and_active_hold() {
    let mut pending = VoiceKeyTracker::default();
    let press = pending.begin(&None).unwrap();
    assert!(
        !pending.lock_in_hold(),
        "1st Command while pending marks Lock"
    );
    assert!(
        !pending.lock_in_hold(),
        "2nd Command while pending toggles back to Hold"
    );
    assert!(!pending.release(), "releasing Option cancels pending Hold");
    assert_eq!(
        pending.complete(press, true),
        None,
        "pending double-Command + release must open nothing"
    );

    let mut tracker = VoiceKeyTracker::default();
    assert!(!tracker.lock_in_hold(), "no hold yet");
    let press = tracker.begin(&None).unwrap();
    assert_eq!(tracker.complete(press, true), Some(VoiceKeyIntent::Hold));
    assert!(
        tracker.lock_in_hold(),
        "1st Command switches active hold to Lock"
    );
    assert!(
        tracker.lock_in_hold(),
        "2nd Command in the same active hold toggles back"
    );
    assert!(
        !tracker.take_locked(),
        "toggled-back hold is no longer locked"
    );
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

#[test]
fn released_lock_is_discarded_on_denial_escape_or_a_new_press() {
    let mut tracker = VoiceKeyTracker::default();
    let released_lock = |tracker: &mut VoiceKeyTracker| {
        let press = tracker.begin(&None).unwrap();
        assert!(!tracker.lock_in_hold());
        assert!(!tracker.release());
        press
    };

    let denied = released_lock(&mut tracker);
    assert_eq!(tracker.complete(denied, false), None);
    assert_eq!(tracker.complete(denied, true), None);

    let canceled = released_lock(&mut tracker);
    tracker.cancel();
    assert_eq!(tracker.complete(canceled, true), None);

    let superseded = released_lock(&mut tracker);
    let current = tracker.begin(&None).unwrap();
    assert_eq!(tracker.complete(superseded, true), None);
    assert_eq!(tracker.complete(current, true), Some(VoiceKeyIntent::Hold));
}

#[test]
fn pending_released_lock_is_cancelled_when_focus_enters_onepassword() {
    let mut tracker = VoiceKeyTracker::default();
    let press = tracker.begin(&focused("com.apple.Terminal")).unwrap();
    assert!(!tracker.lock_in_hold());
    assert!(!tracker.release());
    assert!(tracker
        .begin(&focused("com.agilebits.onepassword7"))
        .is_none());
    assert_eq!(
        tracker.complete(press, true),
        None,
        "switching to 1Password and pressing Option must cancel pending ReleasedLock"
    );
}
