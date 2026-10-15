//! Narrow parent-module insertion; cleanup never starts another child.
use super::*;

impl HostBridge {
    pub(crate) fn fail_current(&self, generation: u64) {
        let current = self
            .capture_current()
            .filter(|connection| connection.generation == generation);
        if let Some(connection) = current {
            connection.fail(errors::unavailable());
        }
    }

    pub(crate) fn capture_current(&self) -> Option<Arc<Connection>> {
        self.current
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .as_ref()
            .map(|(connection, _)| connection.clone())
    }

    pub(crate) fn current_connection(
        &self,
        epoch: u64,
        generation: u64,
    ) -> Option<Arc<Connection>> {
        self.require(epoch).ok()?;
        if self.generation() != generation {
            return None;
        }
        self.current
            .lock()
            .ok()?
            .as_ref()
            .filter(|(connection, _)| connection.generation == generation && connection.is_ready())
            .map(|(connection, _)| connection.clone())
    }

    pub(crate) fn next_request_id(&self) -> Result<u64, ServiceError> {
        self.request
            .fetch_update(Ordering::AcqRel, Ordering::Acquire, |value| {
                if value < 9_007_199_254_740_991 {
                    Some(value + 1)
                } else {
                    None
                }
            })
            .map(|previous| previous + 1)
            .map_err(|_| errors::unavailable())
    }

    /// Account cleanup waits outside callbacks; quit retains its separate five-second bound.
    pub(crate) async fn wait_stopped(&self) {
        let _boot = self.boot.lock().await;
        if let Some(connection) = self.capture_current() {
            super::startup::retain_until_exit(&connection).await;
            let mut current = self
                .current
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            if current
                .as_ref()
                .is_some_and(|(stored, _)| Arc::ptr_eq(stored, &connection))
            {
                current.take();
            }
        }
    }
}
