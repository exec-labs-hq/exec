//! Test-only isolation for the process-global metrics registry.
//!
//! Recording is switched on process-wide, so a test that asserts on the registry
//! would also see requests made by any test running beside it. Tests that turn
//! recording on hold the lock exclusively; tests that send cloud requests hold it
//! shared, so they run together but never while recording is on.
//!
//! The handle is opaque on purpose: each `#[tokio::test]` owns its thread and
//! nothing else on that thread waits on this lock, so holding it across an await
//! is sound, and the handle keeps that explicit instead of hiding it from lints.
use std::sync::{RwLock, RwLockReadGuard, RwLockWriteGuard};

static METRICS_ISOLATION: RwLock<()> = RwLock::new(());

/// Held for the length of a test. Dropping it lets the next test in.
pub(super) struct Isolation {
    _guard: Held,
}

#[allow(dead_code)]
enum Held {
    Exclusive(RwLockWriteGuard<'static, ()>),
    Shared(RwLockReadGuard<'static, ()>),
}

/// For a test that enables recording and reads the registry back.
pub(super) fn exclusive() -> Isolation {
    let guard = METRICS_ISOLATION
        .write()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    Isolation {
        _guard: Held::Exclusive(guard),
    }
}

/// For a test that sends cloud requests and does not assert on metrics.
pub(super) fn shared() -> Isolation {
    let guard = METRICS_ISOLATION
        .read()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    Isolation {
        _guard: Held::Shared(guard),
    }
}
