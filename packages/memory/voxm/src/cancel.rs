//! Cooperative cancellation for long memory operations.
//!
//! Why this exists: the daemon serves one request at a time, so a multi-minute
//! `index_workspace`/`import`/`export` would otherwise make the process deaf to
//! `cancel` and `shutdown` until it finished. Long operations therefore poll a
//! token at safe boundaries, and the transport thread can flip that token while
//! the work is still in flight.
//!
//! Plain English: a shared "stop please" flag that the reader thread can raise
//! and the working code checks between files.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

/// A cheap, clonable cancellation flag shared between the transport thread and
/// the worker executing a long operation.
#[derive(Debug, Clone, Default)]
pub struct CancelToken(Arc<AtomicBool>);

impl CancelToken {
    pub fn new() -> Self {
        Self::default()
    }

    /// A token that is never cancelled. Used by callers with no cancellation
    /// channel (tests, internal maintenance) so they share one code path with
    /// cancellable callers instead of a duplicate implementation.
    pub fn never() -> Self {
        Self::default()
    }

    pub fn cancel(&self) {
        self.0.store(true, Ordering::SeqCst);
    }

    pub fn is_cancelled(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancellation_is_visible_through_clones() {
        let token = CancelToken::new();
        let observer = token.clone();
        assert!(!observer.is_cancelled());
        token.cancel();
        assert!(observer.is_cancelled());
        // Idempotent: a second cancel must not change the observable state.
        token.cancel();
        assert!(observer.is_cancelled());
    }

    #[test]
    fn never_token_stays_uncancelled() {
        assert!(!CancelToken::never().is_cancelled());
    }
}
