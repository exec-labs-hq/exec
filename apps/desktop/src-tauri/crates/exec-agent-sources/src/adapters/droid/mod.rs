//! Factory Droid source adapter.

pub mod discover;
pub mod identity;
pub mod parse;

#[cfg(test)]
mod tests;

use std::path::{Path, PathBuf};

use exec_memory_protocol::types::SourceCapabilities;

use crate::contracts::{NormalizedTrajectory, SourceAdapter, SourceError};
use crate::cursor::SourceCursor;

pub struct DroidAdapter;

impl SourceAdapter for DroidAdapter {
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
            can_configure_mcp: true,
        }
    }

    fn configure_mcp(
        &self,
        user_home: &Path,
    ) -> Result<exec_memory_protocol::types::SourceMcpConfigResult, SourceError> {
        crate::mcp_config::configure_droid_memory_tools(user_home)
    }

    fn mcp_tools_status(
        &self,
        user_home: &Path,
    ) -> Option<exec_memory_protocol::types::SourceMcpToolsStatus> {
        Some(crate::mcp_config::droid_memory_tools_status(user_home))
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
                let session_id = file
                    .file_stem()
                    .map(|s| s.to_string_lossy().to_string())
                    .unwrap_or_else(|| "unknown".into());
                parse::parse_droid_file(file, &session_id, offset)
            },
            on_trajectory,
        )
    }
}
