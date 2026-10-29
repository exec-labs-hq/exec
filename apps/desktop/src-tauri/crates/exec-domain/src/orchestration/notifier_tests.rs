use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use super::notifier::{Notifier, Woken};

fn soon(ms: u64) -> Instant {
    Instant::now() + Duration::from_millis(ms)
}

#[test]
fn a_notification_before_the_sleep_is_not_lost() {
    let notifier = Arc::new(Notifier::default());
    let waiter = notifier.waiter("w1");
    notifier.notify(&["w1"]);
    let started = Instant::now();
    assert_eq!(waiter.wait(soon(5_000)), Woken::Notified);
    assert!(started.elapsed() < Duration::from_millis(500));
}

#[test]
fn a_sleeping_waiter_wakes_quickly_when_notified_from_another_thread() {
    let notifier = Arc::new(Notifier::default());
    let waiter = notifier.waiter("w1");
    let sender = notifier.clone();
    let handle = thread::spawn(move || {
        thread::sleep(Duration::from_millis(30));
        sender.notify(&["w1"]);
    });
    let started = Instant::now();
    assert_eq!(waiter.wait(soon(5_000)), Woken::Notified);
    assert!(started.elapsed() < Duration::from_millis(1_000));
    handle.join().unwrap();
}

#[test]
fn only_the_agent_a_message_is_for_wakes() {
    let notifier = Arc::new(Notifier::default());
    let mine = notifier.waiter("mine");
    let other = notifier.waiter("other");
    notifier.notify(&["other"]);
    assert_eq!(mine.wait(soon(50)), Woken::TimedOut);
    assert_eq!(other.wait(soon(50)), Woken::Notified);
}

#[test]
fn a_wait_times_out_and_a_notification_is_consumed_once() {
    let notifier = Arc::new(Notifier::default());
    let waiter = notifier.waiter("w1");
    assert_eq!(waiter.wait(soon(20)), Woken::TimedOut);
    notifier.notify(&["w1", "w1"]);
    assert_eq!(waiter.wait(soon(50)), Woken::Notified);
    assert_eq!(waiter.wait(soon(20)), Woken::TimedOut);
}

#[test]
fn a_cancelled_wait_ends_at_once() {
    let notifier = Arc::new(Notifier::default());
    let waiter = notifier.waiter("w1");
    let canceller = waiter.canceller();
    let handle = thread::spawn(move || {
        thread::sleep(Duration::from_millis(30));
        canceller.cancel();
    });
    assert_eq!(waiter.wait(soon(5_000)), Woken::Cancelled);
    handle.join().unwrap();
}

#[test]
fn nothing_is_kept_for_an_agent_that_stopped_waiting() {
    let notifier = Arc::new(Notifier::default());
    let first = notifier.waiter("w1");
    let second = notifier.waiter("w1");
    drop(first);
    notifier.notify(&["w1"]);
    assert_eq!(second.wait(soon(50)), Woken::Notified);
    drop(second);
    notifier.notify(&["w1"]);
    let late = notifier.waiter("w1");
    assert_eq!(
        late.wait(soon(20)),
        Woken::TimedOut,
        "a notice before a wait began is not remembered"
    );
}
