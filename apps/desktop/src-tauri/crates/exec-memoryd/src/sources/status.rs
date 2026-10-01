//! Source capability and status helpers.

use exec_memory_protocol::types::SourceStatusKind;

pub fn resolve_runtime_status(
    discovered: usize,
    imported: usize,
    enabled: bool,
) -> SourceStatusKind {
    if !enabled {
        SourceStatusKind::Idle
    } else if imported < discovered {
        SourceStatusKind::Scanning
    } else {
        SourceStatusKind::Healthy
    }
}
