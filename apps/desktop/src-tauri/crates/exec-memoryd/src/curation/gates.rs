//! In-memory dependency backoff for curation network stages.

use std::sync::atomic::{AtomicI64, AtomicU8, Ordering};
use std::sync::Mutex;

use exec_memory_protocol::WriterUnavailable;

const BACKOFF_SECS: [i64; 5] = [60, 120, 300, 900, 3600];

#[derive(Default)]
pub struct CurationGates {
    classifier_until: AtomicI64,
    classifier_level: AtomicU8,
    writer_until: AtomicI64,
    writer_level: AtomicU8,
    /// Why the writer gate is closed, so a job that waits on the gate shows the
    /// same short reason as the run that closed it.
    writer_reason: Mutex<WriterUnavailable>,
}

impl CurationGates {
    pub fn classifier_open(&self, now: i64) -> bool {
        now >= self.classifier_until.load(Ordering::Relaxed)
    }

    pub fn classifier_until(&self) -> i64 {
        self.classifier_until.load(Ordering::Relaxed)
    }

    /// Milliseconds until the classifier gate reopens; zero when it is open.
    pub fn classifier_wait_ms(&self, now: i64) -> u64 {
        u64::try_from(self.classifier_until().saturating_sub(now)).unwrap_or(0) * 1_000
    }

    pub fn classifier_failed(&self, now: i64, fixed_until: Option<i64>) -> i64 {
        next_gate(
            &self.classifier_until,
            &self.classifier_level,
            now,
            fixed_until,
        )
    }

    pub fn classifier_ok(&self) {
        clear_gate(&self.classifier_until, &self.classifier_level);
    }

    pub fn writer_failed(&self, now: i64, fixed_until: Option<i64>) -> i64 {
        next_gate(&self.writer_until, &self.writer_level, now, fixed_until)
    }

    pub fn writer_open(&self, now: i64) -> bool {
        now >= self.writer_until.load(Ordering::Relaxed)
    }

    pub fn writer_until(&self) -> i64 {
        self.writer_until.load(Ordering::Relaxed)
    }

    /// Records the reason the writer just failed, before `writer_failed`.
    pub fn set_writer_reason(&self, reason: WriterUnavailable) {
        *self
            .writer_reason
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = reason;
    }

    pub fn writer_reason(&self) -> WriterUnavailable {
        *self
            .writer_reason
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn writer_ok(&self) {
        clear_gate(&self.writer_until, &self.writer_level);
    }

    pub fn reset(&self) {
        self.classifier_ok();
        self.writer_ok();
    }
}

pub const fn initial_backoff_secs() -> i64 {
    BACKOFF_SECS[0]
}

fn next_gate(until: &AtomicI64, level: &AtomicU8, now: i64, fixed_until: Option<i64>) -> i64 {
    let current = level.fetch_add(1, Ordering::Relaxed) as usize;
    let backoff = BACKOFF_SECS[current.min(BACKOFF_SECS.len() - 1)];
    let next = fixed_until.unwrap_or(now + backoff);
    until.store(next, Ordering::Relaxed);
    next
}

fn clear_gate(until: &AtomicI64, level: &AtomicU8) {
    until.store(0, Ordering::Relaxed);
    level.store(0, Ordering::Relaxed);
}
