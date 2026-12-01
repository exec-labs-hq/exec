//! Closed-label metrics for Open-Source Mode refusals and provider sync failures.

/// Where an unconfigured-key refusal happened in the desktop shell. Values mirror the catalog's `surface`
/// label; `memory` is recorded by the daemon, where that refusal is made.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Surface {
    Voice,
    Dictation,
    Generation,
}

impl Surface {
    const fn label(self) -> &'static str {
        match self {
            Self::Voice => "voice",
            Self::Dictation => "dictation",
            Self::Generation => "generation",
        }
    }
}

/// Where a provider key push failed. Values mirror the catalog's `target` label.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SyncTarget {
    GoApi,
    Daemon,
}

impl SyncTarget {
    const fn label(self) -> &'static str {
        match self {
            Self::GoApi => "go_api",
            Self::Daemon => "daemon",
        }
    }
}

pub fn record_refusal(surface: Surface) {
    exec_runtime_metrics::inc(
        exec_runtime_metrics::OSS_UNCONFIGURED_REFUSALS_TOTAL,
        &[("surface", surface.label())],
    );
}

pub fn record_sync_failure(target: SyncTarget) {
    exec_runtime_metrics::inc(
        exec_runtime_metrics::OSS_PROVIDER_SYNC_FAILURES_TOTAL,
        &[("target", target.label())],
    );
}
