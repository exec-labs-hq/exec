//! Daemon reconciliation for Store-owned immutable terminal Run reports.

use exec_domain::store::Store;

/// Write bounded terminal reports that were left durable but unrecorded.
///
/// Filesystem writes and SQLite cannot share a transaction. The Store therefore
/// writes immutable bytes before it accepts their metadata. A retry after a
/// crash is safe.
pub(crate) fn write_terminal_run_reports(store: &Store, now_ms: i64) -> usize {
    store.write_terminal_run_reports(now_ms)
}

#[cfg(test)]
#[path = "reports/tests.rs"]
mod tests;
