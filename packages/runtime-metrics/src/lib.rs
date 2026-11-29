//! The only metrics adapter for Exec Rust processes.
//!
//! Call sites record with a generated name constant and closed label values:
//!
//! ```ignore
//! exec_runtime_metrics::inc(exec_runtime_metrics::APP_LAUNCHES_TOTAL, &[]);
//! exec_runtime_metrics::observe(
//!     exec_runtime_metrics::APP_CLOUD_REQUEST_DURATION_SECONDS,
//!     seconds,
//!     &[("outcome", "ok")],
//! );
//! ```
//!
//! The catalog (`packages/core/src/metrics/catalog.json`) is the single source
//! of truth. A record that breaks it is refused here and counted, never sent.
//! Recording does nothing until `set_enabled(true)`, so a process the person has
//! opted out of collects nothing, and a library crate under test needs no setup.
//!
//! Recording never blocks on I/O: it updates in-memory aggregates under a short
//! lock. Uploading is the desktop shell's job (see `drain`).

mod directory;
mod fs_io;
mod registry;
mod spool;
mod wire;

#[rustfmt::skip]
mod catalog_gen;

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};

pub use catalog_gen::*;
pub use directory::{default_directory, spool_directory};
pub use fs_io::{ensure_private_dir, sync_dir, write_private_atomic};
pub use registry::{Refusal, Registry, MAX_COUNT};
pub use spool::{
    drain_spool, load_pending, remove_pending, save_pending, write_spool, SPOOL_MAX_BYTES,
    SPOOL_MAX_FILES, SPOOL_TOTAL_MAX_BYTES,
};
pub use wire::{chunk_samples, Batch, Sample, MAX_CHUNK_BYTES, VERSION};

/// One dimension of a metric and the only values it may take.
pub struct Label {
    pub name: &'static str,
    pub values: &'static [&'static str],
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Counter,
    Histogram,
}

/// One catalog entry.
pub struct Definition {
    pub name: &'static str,
    pub kind: Kind,
    pub labels: &'static [Label],
    pub buckets: &'static [f64],
}

static REGISTRY: OnceLock<Registry> = OnceLock::new();
static ENABLED: AtomicBool = AtomicBool::new(false);
static CONSENT_EPOCH: AtomicU64 = AtomicU64::new(0);
static CONSENT_LOCK: Mutex<()> = Mutex::new(());
static REFUSED: AtomicU64 = AtomicU64::new(0);
static DIRTY: AtomicBool = AtomicBool::new(false);
static WAKE: OnceLock<fn()> = OnceLock::new();

/// The process-wide registry.
pub fn global() -> &'static Registry {
    REGISTRY.get_or_init(Registry::default)
}

/// Turns recording on or off. Turning it off also discards anything held.
pub fn set_enabled(enabled: bool) {
    let _consent = CONSENT_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    if ENABLED.swap(enabled, Ordering::AcqRel) != enabled {
        CONSENT_EPOCH.fetch_add(1, Ordering::AcqRel);
    }
    if !enabled {
        global().clear();
        DIRTY.store(false, Ordering::Release);
    }
}

/// Registers the one function called when the registry goes from empty to holding
/// data. The shell uses it to schedule an upload, so an idle process runs no
/// timer at all. The function must be cheap and must not record metrics.
pub fn on_dirty(wake: fn()) {
    let _ = WAKE.set(wake);
}

fn mark_dirty() {
    if !DIRTY.swap(true, Ordering::AcqRel) {
        if let Some(wake) = WAKE.get() {
            wake();
        }
    }
}

pub fn is_enabled() -> bool {
    ENABLED.load(Ordering::Acquire)
}

/// Captures the current collection interval before draining or reading child data.
pub fn consent_epoch() -> Option<u64> {
    let _consent = CONSENT_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    is_enabled().then(|| CONSENT_EPOCH.load(Ordering::Acquire))
}

/// Whether work captured in this interval may still be sent or restored.
pub fn is_current_epoch(epoch: u64) -> bool {
    is_enabled() && CONSENT_EPOCH.load(Ordering::Acquire) == epoch
}

/// Adds one to a counter.
pub fn inc(name: &str, labels: &[(&str, &str)]) {
    add(name, 1.0, labels);
}

/// Adds a non-negative amount to a counter.
pub fn add(name: &str, delta: f64, labels: &[(&str, &str)]) {
    let _consent = CONSENT_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    if is_enabled() {
        match global().add(name, delta, labels) {
            Ok(()) => {
                if delta > 0.0 {
                    mark_dirty();
                }
            }
            Err(_) => {
                REFUSED.fetch_add(1, Ordering::Relaxed);
            }
        }
    }
}

/// Records a value by the metric's kind: a counter adds it, a histogram observes
/// it. For callers that only know a name, such as the webview.
pub fn record(name: &str, value: f64, labels: &[(&str, &str)]) {
    match DEFINITIONS
        .iter()
        .find(|definition| definition.name == name)
        .map(|d| d.kind)
    {
        Some(Kind::Counter) => add(name, value, labels),
        Some(Kind::Histogram) => observe(name, value, labels),
        None => {
            if is_enabled() {
                REFUSED.fetch_add(1, Ordering::Relaxed);
            }
        }
    }
}

/// Records one histogram sample.
pub fn observe(name: &str, value: f64, labels: &[(&str, &str)]) {
    let _consent = CONSENT_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    if is_enabled() {
        note(global().observe(name, value, labels));
    }
}

/// Records a refusal. The reason is a programming error in a producer, so it is
/// counted for tests and diagnostics, not reported.
fn note(result: Result<(), Refusal>) {
    match result {
        Ok(()) => mark_dirty(),
        Err(_) => {
            REFUSED.fetch_add(1, Ordering::Relaxed);
        }
    }
}

/// How many records this process refused for breaking the catalog.
pub fn refused_count() -> u64 {
    REFUSED.load(Ordering::Relaxed)
}

/// Takes the deltas recorded since the last drain. Empty when there are none.
pub fn drain() -> Option<Batch> {
    let _consent = CONSENT_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    drain_locked()
}

/// Drains only the captured consent interval, never a later opt-in's records.
pub fn drain_for_epoch(epoch: u64) -> Option<Batch> {
    let _consent = CONSENT_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    if !is_current_epoch(epoch) {
        return None;
    }
    drain_locked()
}

fn drain_locked() -> Option<Batch> {
    // Cleared first: a record landing during the drain marks the registry dirty again.
    DIRTY.store(false, Ordering::Release);
    let samples = global().drain();
    (!samples.is_empty()).then(|| Batch::new(samples))
}

/// Merges deltas recorded elsewhere: a batch put back after a failed upload, or a
/// child process's spool file. Samples that do not validate are dropped, never
/// retried forever.
pub fn absorb(batch: &Batch) {
    if let Some(epoch) = consent_epoch() {
        absorb_for_epoch(batch, epoch);
    }
}

/// Restores deltas only if consent has not changed since the work began.
/// The epoch check and merge share the lock with opt-out's clear.
pub fn absorb_for_epoch(batch: &Batch, epoch: u64) -> bool {
    let _consent = CONSENT_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    if !is_current_epoch(epoch) {
        return false;
    }
    for sample in &batch.samples {
        note(global().merge(sample));
    }
    true
}

#[cfg(test)]
mod batch_tests;
#[cfg(test)]
mod spool_tests;
#[cfg(test)]
mod tests;
