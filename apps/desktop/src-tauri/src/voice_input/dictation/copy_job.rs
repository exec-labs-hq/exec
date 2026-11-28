//! Admission for clipboard work, outside the take worker.
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

pub(super) fn admit(busy: &Arc<AtomicBool>) -> Option<Lease> {
    busy.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .ok()
        .map(|_| Lease(busy.clone()))
}

pub(super) struct Lease(Arc<AtomicBool>);
impl Drop for Lease {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_one_copy_runs_and_its_lease_releases_on_exit() {
        let busy = Arc::new(AtomicBool::new(false));
        let first = admit(&busy).expect("first copy");
        assert!(admit(&busy).is_none());
        drop(first);
        assert!(admit(&busy).is_some());
    }
}
