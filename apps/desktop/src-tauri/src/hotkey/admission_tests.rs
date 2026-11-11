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
fn voice_key_admission_escape_and_key_changes_cancel_a_partial_double_tap() {
    use super::super::TalkKeys;
    let mut tracker = VoiceKeyTracker::default();
    tracker.key_down(TalkKeys::OptionCommand, 0);
    assert!(!tracker.key_up(50));
    tracker.cancel();
    tracker.key_down(TalkKeys::OptionCommand, 100);
    assert!(!tracker.key_up(150));
    tracker.key_down(TalkKeys::OptionControl, 200);
    assert!(!tracker.key_up(250));
    tracker.key_down(TalkKeys::OptionControl, 300);
    assert!(tracker.key_up(350));
}

#[test]
fn voice_key_admission_a_double_tap_admits_its_own_request_after_releasing_ptt() {
    use super::super::TalkKeys;
    let mut tracker = VoiceKeyTracker::default();
    for now in [0, 100] {
        tracker.begin(&None).unwrap();
        tracker.key_down(TalkKeys::OptionCommand, now);
        let twice = tracker.key_up(now + 50);
        assert!(!tracker.release());
        assert_eq!(twice, now == 100);
    }
    let toggle = tracker.begin(&None).unwrap();
    assert!(tracker.complete(toggle, true));
    tracker.release();
    assert!(
        tracker.begin(&None).is_some(),
        "A hands-free toggle cannot wedge later held presses."
    );
}
