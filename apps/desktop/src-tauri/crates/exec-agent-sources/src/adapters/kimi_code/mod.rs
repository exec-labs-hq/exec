//! Kimi Code source adapter.

pub mod discover;
pub mod identity;
pub mod parse;

#[cfg(test)]
mod tests;

use std::path::{Path, PathBuf};

use exec_memory_protocol::types::SourceCapabilities;

use crate::contracts::{NormalizedTrajectory, SourceAdapter, SourceError};
use crate::cursor::SourceCursor;

pub struct KimiCodeAdapter;

impl SourceAdapter for KimiCodeAdapter {
    fn harness_id(&self) -> &'static str {
        identity::HARNESS_ID
    }

    fn display_name(&self) -> &'static str {
        identity::DISPLAY_NAME
    }

    fn capabilities(&self) -> SourceCapabilities {
        SourceCapabilities {
            can_capture_future: true,
            can_import_history: true,
            can_choose_content_level: true,
            can_refresh: true,
            can_remove_imported_data: true,
            can_configure_mcp: false,
        }
    }

    fn detect(&self, user_home: &Path) -> Option<PathBuf> {
        discover::detect_primary_root(user_home)
    }

    fn scan_streaming(
        &self,
        root: &Path,
        cursor: Option<&SourceCursor>,
        cancelled: &std::sync::atomic::AtomicBool,
        on_trajectory: &mut dyn FnMut(NormalizedTrajectory) -> Result<(), SourceError>,
    ) -> Result<Option<SourceCursor>, SourceError> {
        let files = discover::discover_session_files(root);
        crate::cursor::scan_files_with_manifest_streaming(
            files,
            cursor,
            cancelled,
            |file, offset| {
                let session_id = discover::session_dir(file)
                    .and_then(|dir| dir.file_name())
                    .map(|name| name.to_string_lossy().to_string())
                    .unwrap_or_else(|| "unknown".into());
                parse::parse_kimi_file(file, &session_id, offset)
            },
            on_trajectory,
        )
    }
}
