//! One-shot provider cleanup when a daemon connection reaches its terminal state.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use super::ToolProvider;

/// The reader and reconnect owner can discover the same terminal connection.
/// Exactly one of them releases the provider's retained resources.
#[derive(Clone)]
pub(super) struct ConnectionTeardown {
    provider: Option<Arc<dyn ToolProvider>>,
    ended: Arc<AtomicBool>,
}

impl ConnectionTeardown {
    pub(super) fn new(provider: Option<Arc<dyn ToolProvider>>) -> Self {
        Self {
            provider,
            ended: Arc::new(AtomicBool::new(false)),
        }
    }

    pub(super) fn run(&self) {
        if self.ended.swap(true, Ordering::AcqRel) {
            return;
        }
        if let Some(provider) = &self.provider {
            let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                provider.connection_ended();
            }));
        }
    }
}
