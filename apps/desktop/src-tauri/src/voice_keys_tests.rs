use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use super::admit_press;
use crate::hotkey::VoiceKeyTracker;
use crate::ndjson::WriteAcceptance;
use crate::screen::ink::flow::Controller;
use crate::screen::ink::machine::{Event, Phase};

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
    let outcome = admit_press(
        &tracker,
        press,
        true,
        || WriteAcceptance::Accepted,
        || {},
        || controller.dispatch(Event::KeyDown),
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
    admit_press(
        &tracker,
        press2,
        true,
        || WriteAcceptance::Accepted,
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
        || controller.dispatch(Event::KeyDown),
    );
    // Even if the 300ms hold timer fires afterwards, the machine must never reach Armed.
    controller.dispatch(Event::Timer(1));
    assert_ne!(controller.phase(), Phase::Armed);
    assert_eq!(controller.phase(), Phase::Idle);
    assert_eq!(stops.load(Ordering::SeqCst), 1);
}
