//! Per-artifact mutual exclusion.
//!
//! Writes, patches, KV updates, renames, and publishes are all read-modify-write
//! sequences over several files. Without serialization two callers (an agent and
//! the UI, or two agent calls) can mint the same version number or lose a KV update.
//! The key is the artifact's content directory, which exists for every artifact.
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex, PoisonError};

static LOCKS: LazyLock<Mutex<HashMap<PathBuf, Arc<Mutex<()>>>>> = LazyLock::new(Mutex::default);

/// Runs `action` while holding the lock for `key`.
///
/// A panic inside `action` must not wedge the artifact forever, so poisoning is ignored:
/// every protected sequence re-reads its state from disk on entry.
pub(crate) fn with_lock<R>(key: &Path, action: impl FnOnce() -> R) -> R {
    #[cfg(test)]
    BEFORE_LOCK.with(|slot| {
        let hook = {
            let mut slot = slot.borrow_mut();
            if slot.as_ref().is_some_and(|(path, _)| path == key) {
                slot.take().map(|(_, hook)| hook)
            } else {
                None
            }
        };
        if let Some(hook) = hook {
            hook();
        }
    });
    let slot = {
        let mut map = LOCKS.lock().unwrap_or_else(PoisonError::into_inner);
        // Entries nobody holds (only the map references them) are dropped, so the map
        // stays bounded by the number of artifacts being mutated right now.
        map.retain(|_, slot| Arc::strong_count(slot) > 1);
        map.entry(key.to_path_buf()).or_default().clone()
    };
    let _guard = slot.lock().unwrap_or_else(PoisonError::into_inner);
    action()
}

#[cfg(test)]
type LockHook = (PathBuf, Box<dyn FnOnce()>);
#[cfg(test)]
thread_local! {
    static BEFORE_LOCK: std::cell::RefCell<Option<LockHook>> = const { std::cell::RefCell::new(None) };
}
#[cfg(test)]
pub(super) fn before_next_lock(key: PathBuf, hook: impl FnOnce() + 'static) {
    BEFORE_LOCK.with(|slot| *slot.borrow_mut() = Some((key, Box::new(hook))));
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[test]
    fn same_key_never_runs_two_actions_at_once() {
        let key = PathBuf::from("/tmp/exec-lock-test/same");
        let inside = Arc::new(AtomicUsize::new(0));
        let overlaps = Arc::new(AtomicUsize::new(0));
        let threads: Vec<_> = (0..8)
            .map(|_| {
                let (key, inside, overlaps) = (key.clone(), inside.clone(), overlaps.clone());
                std::thread::spawn(move || {
                    with_lock(&key, || {
                        if inside.fetch_add(1, Ordering::SeqCst) != 0 {
                            overlaps.fetch_add(1, Ordering::SeqCst);
                        }
                        std::thread::sleep(std::time::Duration::from_millis(5));
                        inside.fetch_sub(1, Ordering::SeqCst);
                    });
                })
            })
            .collect();
        for thread in threads {
            thread.join().unwrap();
        }
        assert_eq!(overlaps.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn a_panic_does_not_wedge_the_key_and_idle_entries_are_pruned() {
        let key = PathBuf::from("/tmp/exec-lock-test/panic");
        let crashed = std::panic::catch_unwind(|| with_lock(&key, || panic!("boom")));
        assert!(crashed.is_err());
        assert_eq!(with_lock(&key, || 7), 7);
        with_lock(Path::new("/tmp/exec-lock-test/other"), || ());
        let map = LOCKS.lock().unwrap_or_else(PoisonError::into_inner);
        assert!(!map.contains_key(&key));
    }
}
