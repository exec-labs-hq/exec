//! Serialize native effects off the main thread with a bounded admission wait.
use std::sync::{Mutex, MutexGuard, TryLockError};
use std::time::{Duration, Instant};
static ACTIONS: Mutex<()> = Mutex::new(());
const BUSY: &str = "Computer use is busy. No action was started. Try again.";
pub(super) fn lock() -> Result<MutexGuard<'static, ()>, &'static str> {
    acquire(&ACTIONS, Duration::from_secs(5))
}
/// Human controls may drain a bounded in-progress placement before moving or releasing.
pub(super) fn drain() -> Result<MutexGuard<'static, ()>, &'static str> {
    acquire(&ACTIONS, Duration::from_secs(20))
}
fn acquire(lock: &Mutex<()>, timeout: Duration) -> Result<MutexGuard<'_, ()>, &'static str> {
    let deadline = Instant::now() + timeout;
    loop {
        if Instant::now() >= deadline {
            return Err(BUSY);
        }
        match lock.try_lock() {
            Ok(guard) => return Ok(guard),
            Err(TryLockError::Poisoned(error)) => return Ok(error.into_inner()),
            Err(TryLockError::WouldBlock) => {}
        }
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(BUSY);
        }
        std::thread::sleep(remaining.min(Duration::from_millis(5)));
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    #[test]
    fn an_expired_request_cannot_start_even_if_the_lock_is_free() {
        let lock = Mutex::new(());
        assert!(acquire(&lock, Duration::ZERO).is_err());
    }
    #[test]
    fn queued_action_expires_without_running_later() {
        let lock = Arc::new(Mutex::new(()));
        let held = lock.lock().unwrap();
        let waiter_lock = Arc::clone(&lock);
        let (sender, receiver) = std::sync::mpsc::channel();
        let waiter = std::thread::spawn(move || {
            sender
                .send(acquire(&waiter_lock, Duration::from_millis(10)).is_err())
                .unwrap();
        });
        let timed_out = receiver.recv_timeout(Duration::from_millis(150));
        drop(held);
        waiter.join().unwrap();
        assert_eq!(timed_out, Ok(true));
    }
}
