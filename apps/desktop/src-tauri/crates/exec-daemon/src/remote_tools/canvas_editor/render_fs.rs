//! Private renderer staging and bounded publication using workspace descriptors.

use std::io;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;

use exec_mcp_protocol::tool::{ErrorCode, ToolError};
use serde_json::Value;

use super::studio_fs::{copy_regular, filesystem_error, read_regular};
use super::video_snapshot::{MAX_FRAME_BYTES, MAX_MEDIA_BYTES};

pub(super) const MAX_RENDER_BYTES: u64 = 512 * 1024 * 1024;
const MAX_RENDER_ASSETS: usize = 1024;

pub(super) fn renderer_stage() -> Result<tempfile::TempDir, ToolError> {
    let directory =
        crate::linux_media::cdp_pipe::chromium_temp_dir().map_err(|_| filesystem_error())?;
    std::fs::set_permissions(directory.path(), std::fs::Permissions::from_mode(0o700))
        .map_err(|_| filesystem_error())?;
    Ok(directory)
}

pub(super) fn stage_assets(
    compiled: &Value,
    workspace: &Path,
    project: &Path,
    destination: &Path,
) -> Result<(), ToolError> {
    let Some(assets) = compiled["assets"].as_array() else {
        return Ok(());
    };
    if assets.len() > MAX_RENDER_ASSETS {
        return Err(asset_error());
    }
    let mut remaining = MAX_RENDER_BYTES;
    for item in assets {
        let hash = item["hash"]
            .as_str()
            .filter(|text| {
                matches!(text.len(), 40 | 64)
                    && text
                        .bytes()
                        .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
            })
            .ok_or_else(asset_error)?;
        let ext = item["ext"]
            .as_str()
            .filter(|ext| {
                ext.len() <= 16
                    && ext.split('.').all(|part| {
                        !part.is_empty()
                            && part
                                .bytes()
                                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
                    })
            })
            .ok_or_else(asset_error)?;
        let name = format!("{hash}.{ext}");
        let source = project.join("media").join(&hash[..2]).join(&name);
        match copy_regular(
            workspace,
            &source,
            remaining.min(MAX_MEDIA_BYTES),
            destination,
            Path::new(&name),
        ) {
            Ok(bytes) => remaining -= bytes,
            Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
            Err(_) => return Err(asset_error()),
        }
    }
    Ok(())
}

pub(super) fn stage_image(stage: &Path, path: &Path) -> Option<Vec<u8>> {
    let relative = path.strip_prefix(stage).ok()?;
    read_regular(stage, relative, MAX_FRAME_BYTES).ok()
}

pub(super) fn publish(
    stage: &Path,
    output: &str,
    workspace: &Path,
    relative: &Path,
    limit: u64,
) -> Result<u64, ToolError> {
    copy_regular(stage, Path::new(output), limit, workspace, relative)
        .map_err(|_| filesystem_error())
}

fn asset_error() -> ToolError {
    ToolError::new(
        ErrorCode::InvalidArguments,
        "A capture asset is invalid or exceeds its size limit.",
    )
}
