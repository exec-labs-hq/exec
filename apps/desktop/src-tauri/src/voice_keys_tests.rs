use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use crate::context::{is_sensitive_context, FocusedApp};
use crate::hotkey::{
    chord::Chord, Gesture, HotkeyConfig, TalkKeys, VoiceKeyIntent, VoiceKeyTracker,
};
use crate::ndjson::WriteAcceptance;
use crate::screen::ink::flow::Controller;
use crate::screen::ink::machine::{Event, Phase};
use crate::screen::ink::ScreenTool;

#[test]
fn key_up_before_on_ptt_started_never_reaches_armed() {
    let tracker = Arc::new(Mutex::new(VoiceKeyTracker::default()));
    let controller = Controller::for_test();
    let stops = Arc::new(AtomicUsize::new(0));

    // Key down begins admission.
    controller.pressed();
    let press = {
        let mut guard = tracker.lock().unwrap();
        guard.begin(&None).expect("press begins")
    };

    // Case 1: key goes up while microphone check is still in flight (before admit_press locks tracker).
    {
        let mut guard = tracker.lock().unwrap();
        let stop = guard.release();
        assert!(!stop);
    }
    controller.released(Box::new(|| {}));
    let outcome = VoiceKeyTracker::admit_press(
        &tracker,
        press,
        true,
        || false,
        false,
        false,
        |_| WriteAcceptance::Accepted,
        || {},
        || controller.dispatch(Event::KeyDown(ScreenTool::Pencil)),
    );
    assert!(outcome.is_none());
    assert_eq!(controller.phase(), Phase::Idle);

    // Case 2: key goes up immediately after tracker admission completes (racing on_ptt_started).
    controller.pressed();
    let press2 = {
        let mut guard = tracker.lock().unwrap();
        guard.begin(&None).expect("second press begins")
    };
    let tracker_up = tracker.clone();
    let controller_up = controller.clone();
    let stops_up = stops.clone();
    VoiceKeyTracker::admit_press(
        &tracker,
        press2,
        true,
        || false,
        false,
        false,
        |_| WriteAcceptance::Accepted,
        move || {
            let stop = {
                let mut guard = tracker_up.lock().unwrap();
                guard.release()
            };
            controller_up.released(Box::new(move || {
                if stop {
                    stops_up.fetch_add(1, Ordering::SeqCst);
                }
            }));
        },
        || controller.dispatch(Event::KeyDown(ScreenTool::Pencil)),
    );
    // Even if the 300ms hold timer fires afterwards, the machine must never reach Armed.
    controller.dispatch(Event::Timer(1));
    assert_ne!(controller.phase(), Phase::Armed);
    assert_eq!(controller.phase(), Phase::Idle);
    assert_eq!(stops.load(Ordering::SeqCst), 1);
}

#[test]
fn command_pressed_during_permission_check_locks_the_admitted_press() {
    let tracker = Mutex::new(VoiceKeyTracker::default());
    let press = {
        let mut guard = tracker.lock().unwrap();
        let press = guard.begin(&None).unwrap();
        assert!(!guard.lock_in_hold());
        press
    };
    assert_eq!(
        VoiceKeyTracker::admit_press(
            &tracker,
            press,
            true,
            || false,
            false,
            false,
            |intent| {
                assert_eq!(intent, VoiceKeyIntent::Lock);
                WriteAcceptance::Accepted
            },
            || {},
            || {}
        ),
        Some(Some(WriteAcceptance::Accepted)),
    );
    assert!(tracker.lock().unwrap().take_locked());
}

#[test]
fn released_option_command_chord_locks_after_permission_without_arming_screen_ink() {
    let tracker = Mutex::new(VoiceKeyTracker::default());
    let mut chord = Chord::default();
    chord.reconfigure(TalkKeys::LeftOption);
    let option = 0x0008_0020;
    let command = 0x0010_0008;

    assert_eq!(chord.on_flags(58, option), Some(Gesture::PushToTalkDown));
    let press = tracker.lock().unwrap().begin(&None).unwrap();
    assert_eq!(
        chord.on_flags(55, option | command),
        Some(Gesture::HandsFreeToggle)
    );
    assert!(!tracker.lock().unwrap().lock_in_hold());
    assert_eq!(chord.on_flags(55, option), None);
    assert_eq!(chord.on_flags(58, 0), Some(Gesture::PushToTalkUp));
    assert!(!tracker.lock().unwrap().release());

    assert_eq!(
        VoiceKeyTracker::admit_press(
            &tracker,
            press,
            true,
            || false,
            false,
            false,
            |intent| {
                assert_eq!(intent, VoiceKeyIntent::ReleasedLock);
                WriteAcceptance::Accepted
            },
            || {},
            || panic!("a released key cannot arm the screen tool"),
        ),
        Some(Some(WriteAcceptance::Accepted)),
    );
    assert!(tracker.lock().unwrap().begin(&None).is_some());
}

#[test]
fn focus_switch_to_onepassword_or_late_pause_cancels_pending_admission() {
    let tracker = Mutex::new(VoiceKeyTracker::default());
    let press = {
        let mut guard = tracker.lock().unwrap();
        let p = guard.begin(&None).unwrap();
        assert!(!guard.lock_in_hold());
        assert!(!guard.release());
        p
    };
    let onepassword = Some(FocusedApp {
        bundle_id: "com.agilebits.onepassword7".into(),
        window_title: "Vault".into(),
        is_terminal: false,
        is_editor: false,
    });
    let outcome = VoiceKeyTracker::admit_press(
        &tracker,
        press,
        true,
        || is_sensitive_context(&onepassword),
        false,
        false,
        |_| panic!("must not open mic in 1Password"),
        || {},
        || panic!("must not start ink in 1Password"),
    );
    assert!(outcome.is_none());

    let hotkey = HotkeyConfig::new(TalkKeys::LeftOption);
    hotkey.set_paused(false);
    let press2 = tracker.lock().unwrap().begin(&None).unwrap();
    hotkey.set_paused(true);
    let paused_outcome = VoiceKeyTracker::admit_press(
        &tracker,
        press2,
        true,
        || hotkey.is_paused(),
        false,
        false,
        |_| panic!("must not open mic when paused"),
        || {},
        || panic!("must not start ink when paused"),
    );
    assert!(paused_outcome.is_none());
    assert!(tracker.lock().unwrap().begin(&None).is_some());
}

#[test]
fn snoozed_press_and_active_handsfree_hangup_skip_ink_and_cancel_tracker() {
    let tracker = Mutex::new(VoiceKeyTracker::default());
    let snoozed_press = tracker.lock().unwrap().begin(&None).unwrap();
    let snoozed_outcome = VoiceKeyTracker::admit_press(
        &tracker,
        snoozed_press,
        true,
        || false,
        false,
        true,
        |_| WriteAcceptance::Accepted,
        || {},
        || panic!("snoozed start must not arm screen ink"),
    );
    assert_eq!(snoozed_outcome, Some(Some(WriteAcceptance::Accepted)));
    assert!(
        tracker.lock().unwrap().begin(&None).is_some(),
        "snoozed no-op must not leave tracker active"
    );
    tracker.lock().unwrap().cancel();

    // Fast Option + Command while handsfree_active == true hangs up: must NOT call start_ink!
    let hangup_press = {
        let mut guard = tracker.lock().unwrap();
        let p = guard.begin(&None).unwrap();
        assert!(!guard.lock_in_hold());
        p
    };
    let hangup_outcome = VoiceKeyTracker::admit_press(
        &tracker,
        hangup_press,
        true,
        || false,
        true,
        false,
        |intent| {
            assert_eq!(intent, VoiceKeyIntent::Lock);
            WriteAcceptance::Accepted
        },
        || {},
        || panic!("hanging up an active hands-free call must not flash screen ink"),
    );
    assert_eq!(hangup_outcome, Some(Some(WriteAcceptance::Accepted)));
    assert!(
        !tracker.lock().unwrap().release(),
        "hangup chord must cancel tracker so key release is a clean no-op"
    );

    // Active PTT hold -> 1st Command locks -> 2nd Command hangs up and cancels tracker + ink!
    let hold_press = tracker.lock().unwrap().begin(&None).unwrap();
    VoiceKeyTracker::admit_press(
        &tracker,
        hold_press,
        true,
        || false,
        false,
        false,
        |_| WriteAcceptance::Accepted,
        || {},
        || {},
    );
    let toggles = AtomicUsize::new(0);
    let ink_cancels = AtomicUsize::new(0);
    VoiceKeyTracker::toggle_in_hold(
        &tracker,
        false,
        false,
        false,
        || {
            toggles.fetch_add(1, Ordering::SeqCst);
        },
        || {
            ink_cancels.fetch_add(1, Ordering::SeqCst);
        },
    );
    assert_eq!(toggles.load(Ordering::SeqCst), 1);
    assert_eq!(ink_cancels.load(Ordering::SeqCst), 0);

    VoiceKeyTracker::toggle_in_hold(
        &tracker,
        false,
        false,
        false,
        || {
            toggles.fetch_add(1, Ordering::SeqCst);
        },
        || {
            ink_cancels.fetch_add(1, Ordering::SeqCst);
        },
    );
    assert_eq!(toggles.load(Ordering::SeqCst), 2);
    assert_eq!(ink_cancels.load(Ordering::SeqCst), 1);
    assert!(!tracker.lock().unwrap().release());
}
