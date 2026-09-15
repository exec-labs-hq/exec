//! Read-only transcript diagnostics projection.

use super::*;

/// Run the payload-free, read-only transcript and artifact integrity audit.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HarnessTranscriptDiagnostics {
    pub(super) integrity: crate::store::integrity::TranscriptIntegrityReport,
    pub(super) runtime: TranscriptDiagnosticSnapshot,
}
