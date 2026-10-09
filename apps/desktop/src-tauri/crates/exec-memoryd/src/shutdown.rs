//! Graceful shutdown coordinator for exec-memoryd.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tokio::sync::Notify;

#[derive(Clone, Debug)]
pub struct ShutdownSignal {
    is_shutting_down: Arc<AtomicBool>,
    notify: Arc<Notify>,
}

pub type ShutdownCoordinator = ShutdownSignal;

impl Default for ShutdownSignal {
    fn default() -> Self {
        Self::new()
    }
}

impl ShutdownSignal {
    pub fn new() -> Self {
        Self {
            is_shutting_down: Arc::new(AtomicBool::new(false)),
            notify: Arc::new(Notify::new()),
        }
    }

    pub fn subscribe(&self) -> Self {
        self.clone()
    }

    pub fn is_triggered(&self) -> bool {
        self.is_shutting_down.load(Ordering::Relaxed)
    }

    pub fn trigger(&self) {
        if !self.is_shutting_down.swap(true, Ordering::SeqCst) {
            self.notify.notify_waiters();
        }
    }

    pub fn shutdown(&self) {
        self.trigger();
    }

    pub async fn wait(&self) {
        self.wait_after_check(|| {}).await;
    }

    async fn wait_after_check(&self, hook: impl FnOnce()) {
        let notified = self.notify.notified();
        tokio::pin!(notified);
        notified.as_mut().enable();
        if self.is_triggered() {
            return;
        }
        hook();
        notified.await;
    }

    pub async fn recv(&mut self) {
        self.wait().await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn shutdown_between_check_and_wait_is_observed() {
        let signal = ShutdownSignal::new();
        assert!(tokio::time::timeout(
            std::time::Duration::from_millis(50),
            signal.wait_after_check(|| signal.trigger())
        )
        .await
        .is_ok());
    }
}
