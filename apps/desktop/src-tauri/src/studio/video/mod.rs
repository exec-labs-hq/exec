//! Native media helper supervision and heavy video job lifecycle.

pub mod commands;
pub mod contact_sheet;
pub mod derive;
pub mod helper;
pub mod helper_call;
pub mod helper_fs;
pub mod helper_io;
mod helper_stage;
pub mod helper_types;
pub mod job;
pub(crate) mod motion3d_component;
mod motion3d_store;
pub(in crate::studio) mod project_package;
pub(crate) mod scene_still;

#[cfg(test)]
mod contact_sheet_tests;
#[cfg(test)]
mod helper_call_tests;
#[cfg(test)]
mod helper_fault_tests;
#[cfg(test)]
mod helper_security_tests;
#[cfg(test)]
mod helper_tests;
#[cfg(test)]
mod security_lint_tests;

use std::path::{Path, PathBuf};

pub const VIDEO_TMP_DIR: &str = "video-tmp";

pub fn video_tmp_root(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join(VIDEO_TMP_DIR)
}

pub(crate) fn validate_job_id(job_id: &str) -> bool {
    !job_id.is_empty()
        && job_id.len() <= 128
        && job_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}
