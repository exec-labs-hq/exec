//! The key release that a picture is holding back.
//!
//! A release held for a picture must reach the voice exactly once: when the picture is sent, when
//! a new press begins, or when waiting has gone on too long, whichever is first. It must never be
//! run twice, and a late timer for an old release must not run a newer one.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};

pub(crate) type Finish = Box<dyn FnOnce() + Send>;

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

#[derive(Default)]
pub(super) struct ReleaseHold {
    held: Mutex<Option<(u64, Finish)>>,
    issued: AtomicU64,
}

impl ReleaseHold {
    /// Keep `finish` until `run`. Returns the token that names this hold.
    pub(super) fn hold(&self, finish: Finish) -> u64 {
        let token = self.issued.fetch_add(1, Ordering::Relaxed);
        *lock(&self.held) = Some((token, finish));
        token
    }

    /// Run what is held, if anything. The lock is released first, so `finish` may do anything.
    pub(super) fn run(&self) {
        let held = lock(&self.held).take();
        if let Some((_, finish)) = held {
            finish();
        }
    }

    /// Whether the hold named by `token` is still waiting.
    pub(super) fn waiting(&self, token: u64) -> bool {
        lock(&self.held)
            .as_ref()
            .is_some_and(|(held, _)| *held == token)
    }

    /// Run the hold named by `token`, but only if it is still the one waiting.
    pub(super) fn run_if(&self, token: u64) {
        let mut slot = lock(&self.held);
        if slot.as_ref().is_some_and(|(held, _)| *held == token) {
            let (_, finish) = slot.take().expect("checked above");
            drop(slot);
            finish();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;
    use std::sync::Arc;

    fn counting() -> (Arc<AtomicUsize>, Finish) {
        let count = Arc::new(AtomicUsize::new(0));
        let again = count.clone();
        (
            count,
            Box::new(move || {
                again.fetch_add(1, Ordering::SeqCst);
            }),
        )
    }

    #[test]
    fn a_held_release_runs_exactly_once() {
        let hold = ReleaseHold::default();
        let (count, finish) = counting();
        let token = hold.hold(finish);
        assert!(hold.waiting(token));
        hold.run();
        hold.run();
        hold.run_if(token);
        assert_eq!(count.load(Ordering::SeqCst), 1);
        assert!(!hold.waiting(token));
    }

    // Wrong outcome: the timer of an old release running the release of a newer press.
    #[test]
    fn an_old_timer_cannot_run_a_newer_hold() {
        let hold = ReleaseHold::default();
        let (old, finish_old) = counting();
        let old_token = hold.hold(finish_old);
        hold.run();
        let (new, finish_new) = counting();
        let new_token = hold.hold(finish_new);
        hold.run_if(old_token);
        assert_eq!(
            (old.load(Ordering::SeqCst), new.load(Ordering::SeqCst)),
            (1, 0)
        );
        hold.run_if(new_token);
        assert_eq!(new.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn running_with_nothing_held_does_nothing() {
        let hold = ReleaseHold::default();
        hold.run();
        hold.run_if(7);
    }

    #[test]
    fn the_release_may_hold_again_while_it_runs() {
        let hold = Arc::new(ReleaseHold::default());
        let (count, inner) = counting();
        let again = hold.clone();
        hold.hold(Box::new(move || {
            again.hold(inner);
        }));
        hold.run();
        assert_eq!(count.load(Ordering::SeqCst), 0, "the new hold waits");
        hold.run();
        assert_eq!(count.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn poisoned_hold_recovers_without_panicking() {
        let hold = Arc::new(ReleaseHold::default());
        let poisoned = hold.clone();
        let _ = std::thread::spawn(move || {
            let _guard = poisoned.held.lock().unwrap();
            panic!("poison hold");
        })
        .join();
        let (count, finish) = counting();
        let token = hold.hold(finish);
        assert!(hold.waiting(token));
        hold.run_if(token);
        assert_eq!(count.load(Ordering::SeqCst), 1);
    }
}
