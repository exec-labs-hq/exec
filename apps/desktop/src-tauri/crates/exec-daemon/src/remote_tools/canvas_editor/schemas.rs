//! `CANVAS_TOOLS` descriptors, PNG preview encoder, and path validation for `canvas_editor`.

use std::io::BufWriter;
use std::path::{Component, Path, PathBuf};

use exec_mcp_protocol::canvas::CANVAS_TOOLS;
use exec_mcp_protocol::tool::{Effect, ErrorCode, ToolClass, ToolDescriptor, ToolError};
use serde_json::json;

pub(super) fn clean_rel(raw: &str) -> Result<PathBuf, ToolError> {
    if raw.is_empty() || raw.contains('\0') {
        return Err(ToolError::new(
            ErrorCode::InvalidArguments,
            "Invalid file path.",
        ));
    }
    let mut out = PathBuf::new();
    for c in Path::new(raw).components() {
        match c {
            Component::Normal(s) => out.push(s),
            _ => {
                return Err(ToolError::new(
                    ErrorCode::InvalidArguments,
                    "Path traversal denied.",
                ))
            }
        }
    }
    Ok(out)
}

pub(super) fn render_preview_png(w: u32, h: u32) -> Result<Vec<u8>, ToolError> {
    let mut buf = Vec::new();
    {
        let mut enc = png::Encoder::new(BufWriter::new(&mut buf), w, h);
        enc.set_color(png::ColorType::Rgba);
        enc.set_depth(png::BitDepth::Eight);
        let mut writer = enc
            .write_header()
            .map_err(|_| ToolError::new(ErrorCode::Internal, "PNG header error."))?;
        writer
            .write_image_data(&vec![24u8; (w * h * 4) as usize])
            .map_err(|_| ToolError::new(ErrorCode::Internal, "PNG data error."))?;
    }
    Ok(buf)
}

pub fn studio_descriptors() -> Vec<ToolDescriptor> {
    CANVAS_TOOLS
        .iter()
        .map(|&name| {
            let effect = match name {
                "canvas_list"
                | "canvas_read"
                | "canvas_describe"
                | "canvas_selection"
                | "canvas_get_jsx"
                | "canvas_screenshot"
                | "canvas_query"
                | "canvas_export_code"
                | "canvas_models"
                | "canvas_generation_status"
                | "video_models"
                | "video_generation_status"
                | "canvas_tools"
                | "canvas_tool_schema"
                | "canvas_call"
                | "video_media_probe"
                | "video_timeline_verify"
                | "video_timeline_read"
                | "video_motion_blocks"
                | "video_motion_check"
                | "video_timeline_look"
                | "video_render_status" => Effect::Read,
                "canvas_generate_image"
                | "video_generate_audio"
                | "video_generate"
                | "video_media_transcribe"
                | "video_render_start"
                | "video_project_package" => Effect::External,
                _ => Effect::Write,
            };
            let parked = matches!(
                name,
                "canvas_generation_status"
                    | "video_generation_status"
                    | "video_motion_check"
                    | "video_timeline_look"
                    | "video_render_status"
                    | "video_media_transcribe"
                    | "video_project_package"
            );
            ToolDescriptor {
                name: name.to_owned(),
                title: None,
                description: format!("Headless Studio tool {name}."),
                input_schema: json!({ "type": "object", "additionalProperties": true }),
                effect,
                timeout_ms: Some(30_000),
                max_in_flight: Some(8),
                class: if parked {
                    ToolClass::Parked
                } else {
                    ToolClass::Call
                },
                scope: None,
            }
        })
        .collect()
}
