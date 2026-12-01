//! OSS mode runtime memory gate control and mutation guard.

use exec_domain::reliability::ServiceError;

use crate::memory::OssMemoryGate;
use crate::services::Services;

const MEMORY_NOT_CONFIGURED_CODE: &str = "memory_not_configured";
const MEMORY_NOT_CONFIGURED_MESSAGE: &str =
    "Memory is paused until an OpenRouter API key is configured in Settings.";

/// Applies an authenticated native-channel update for OSS memory readiness,
/// starting or stopping the supervised `exec-memoryd` child in lockstep.
pub(crate) fn apply_oss_memory_enabled(services: &Services, enabled: bool) {
    if !services.oss_memory_gate.is_oss_mode() {
        return;
    }
    if enabled {
        // Resume capture before the gate opens so nothing queued after this point is skipped.
        set_outbox_capture(services, true);
        if services.memory.is_managed_lifecycle() {
            if let Err(error) = services.runtime.block_on(services.memory.start()) {
                tracing::warn!(
                    target: "memory",
                    code = %error.code,
                    "memory service startup deferred on oss enable"
                );
            }
        }
        services.oss_memory_gate.set_openrouter_configured(true);
    } else {
        services.oss_memory_gate.set_openrouter_configured(false);
        set_outbox_capture(services, false);
        if services.memory.is_managed_lifecycle() {
            services.memory.stop();
        }
    }
}

/// Without a provider key nothing drains the memory outbox, so capture pauses instead of letting SQLite
/// grow for as long as the key is missing.
pub(crate) fn set_outbox_capture(services: &Services, enabled: bool) {
    if let Err(error) = services.store.set_memory_outbox_capture(enabled) {
        tracing::warn!(
            target: "memory",
            code = %error,
            enabled,
            "could not switch memory outbox capture"
        );
    }
}

/// Refuses mutating, syncing, or processing memory operations while OSS mode
/// has no configured OpenRouter key. Read-only inspection and cancel operations
/// remain available so Settings and Memory views can render cleanly.
pub(super) fn ensure_memory_op_allowed(
    gate: &OssMemoryGate,
    op_name: &str,
) -> Result<(), ServiceError> {
    if gate.is_enabled() || !requires_configured_memory(op_name) {
        return Ok(());
    }
    exec_runtime_metrics::inc(
        exec_runtime_metrics::OSS_UNCONFIGURED_REFUSALS_TOTAL,
        &[("surface", "memory")],
    );
    tracing::warn!(
        target: "memory",
        op = op_name,
        "memory operation refused while openrouter is unconfigured"
    );
    Err(ServiceError::new(
        MEMORY_NOT_CONFIGURED_CODE,
        MEMORY_NOT_CONFIGURED_MESSAGE,
        false,
    ))
}

fn requires_configured_memory(name: &str) -> bool {
    matches!(
        name,
        "memory_create"
            | "memory_update"
            | "memory_archive"
            | "memory_restore"
            | "memory_conflict_resolve"
            | "memory_feedback"
            | "memory_settings_update"
            | "memory_processing_retry"
            | "memory_trajectory_process"
            | "memory_trajectory_skip"
            | "memory_candidate_update"
            | "memory_candidate_approve"
            | "memory_candidate_dismiss"
            | "memory_source_configure"
            | "memory_source_refresh"
            | "memory_source_data_delete"
            | "memory_source_mcp_configure"
            | "memory_sync_start"
            | "memory_import_start"
            | "memory_reindex_start"
    )
}

#[cfg(test)]
#[path = "oss_lifecycle_tests.rs"]
mod lifecycle_tests;

#[cfg(test)]
#[path = "oss_unit_tests.rs"]
mod tests;
