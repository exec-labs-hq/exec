//! Payload-free runtime counters for the Harness Host boundary.

use std::sync::atomic::{AtomicU64, Ordering};

use serde::Serialize;

#[derive(Default)]
pub(crate) struct TranscriptDiagnosticCounters {
    frames_observed: AtomicU64,
    durable_commits: AtomicU64,
    rejected_frames: AtomicU64,
    persistence_failures: AtomicU64,
    session_quarantines: AtomicU64,
    host_epoch_failures: AtomicU64,
    artifact_streams_opened: AtomicU64,
    artifact_streams_finalized: AtomicU64,
    artifact_failures: AtomicU64,
    artifact_bytes_finalized: AtomicU64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TranscriptDiagnosticSnapshot {
    pub frames_observed: u64,
    pub durable_commits: u64,
    pub rejected_frames: u64,
    pub persistence_failures: u64,
    pub session_quarantines: u64,
    pub host_epoch_failures: u64,
    pub artifact_streams_opened: u64,
    pub artifact_streams_finalized: u64,
    pub artifact_failures: u64,
    pub artifact_bytes_finalized: u64,
}

impl TranscriptDiagnosticCounters {
    pub(crate) fn observed(&self) {
        self.frames_observed.fetch_add(1, Ordering::Relaxed);
    }

    pub(crate) fn committed(&self) {
        self.durable_commits.fetch_add(1, Ordering::Relaxed);
    }

    pub(crate) fn rejected(&self) {
        self.rejected_frames.fetch_add(1, Ordering::Relaxed);
    }

    pub(crate) fn persistence_failed(&self) {
        self.persistence_failures.fetch_add(1, Ordering::Relaxed);
    }

    pub(crate) fn quarantined(&self) {
        self.session_quarantines.fetch_add(1, Ordering::Relaxed);
    }

    pub(crate) fn epoch_failed(&self) {
        self.host_epoch_failures.fetch_add(1, Ordering::Relaxed);
    }

    pub(crate) fn artifact_opened(&self) {
        self.artifact_streams_opened.fetch_add(1, Ordering::Relaxed);
    }

    pub(crate) fn artifact_finalized(&self, bytes: u64) {
        self.artifact_streams_finalized
            .fetch_add(1, Ordering::Relaxed);
        self.artifact_bytes_finalized
            .fetch_add(bytes, Ordering::Relaxed);
    }

    pub(crate) fn artifact_failed(&self) {
        self.artifact_failures.fetch_add(1, Ordering::Relaxed);
    }

    pub(crate) fn snapshot(&self) -> TranscriptDiagnosticSnapshot {
        TranscriptDiagnosticSnapshot {
            frames_observed: self.frames_observed.load(Ordering::Relaxed),
            durable_commits: self.durable_commits.load(Ordering::Relaxed),
            rejected_frames: self.rejected_frames.load(Ordering::Relaxed),
            persistence_failures: self.persistence_failures.load(Ordering::Relaxed),
            session_quarantines: self.session_quarantines.load(Ordering::Relaxed),
            host_epoch_failures: self.host_epoch_failures.load(Ordering::Relaxed),
            artifact_streams_opened: self.artifact_streams_opened.load(Ordering::Relaxed),
            artifact_streams_finalized: self.artifact_streams_finalized.load(Ordering::Relaxed),
            artifact_failures: self.artifact_failures.load(Ordering::Relaxed),
            artifact_bytes_finalized: self.artifact_bytes_finalized.load(Ordering::Relaxed),
        }
    }
}
