//! Small memory-only queue. Signed-out clicks remain opaque until Console signs in.
use std::collections::VecDeque;
use std::sync::Mutex;

#[derive(Default)]
pub(super) struct Pending(Mutex<VecDeque<String>>);
impl Pending {
    pub(super) fn push(&self, id: String) -> bool {
        let Ok(mut queue) = self.0.try_lock() else {
            return false;
        };
        if queue.contains(&id) {
            return false;
        }
        if queue.len() == 8 {
            queue.pop_front();
        }
        queue.push_back(id);
        true
    }
    pub(super) fn take(&self, window: &str, signed_in: bool) -> Result<Option<String>, String> {
        if window != "console" || !signed_in {
            return Err("not_allowed".into());
        }
        self.0
            .try_lock()
            .map(|mut queue| queue.pop_front())
            .map_err(|_| "activation_unavailable".into())
    }
}

#[cfg(test)]
mod tests {
    use super::Pending;
    #[test]
    fn a_busy_consumer_never_blocks_the_native_click_callback() {
        let queue = Pending::default();
        let _consumer = queue.0.lock().unwrap();
        assert!(!queue.push("opaque-id".into()));
    }
}
