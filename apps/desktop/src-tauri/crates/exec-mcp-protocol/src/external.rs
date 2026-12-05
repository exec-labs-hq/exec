//! Restrictions requested by a local registration; only the authority can grant them.
use serde::{Deserialize, Serialize};

use crate::{
    canvas::CANVAS_TOOLS,
    tool::{Effect, ToolDescriptor},
};

pub const TOOLSETS: [&str; 7] = [
    "browser",
    "canvas",
    "video",
    "artifacts",
    "memory",
    "computer",
    "swarm",
];
/// The curated `video` toolset: the 19 first-class Canvas Video tools. It is additive to `canvas` (which keeps
/// every Canvas tool) and carries no discovery doors, drawing or design tools. Read-only mode still drops the
/// write and external ones through `allows_tool`.
pub const VIDEO_TOOLS: [&str; 20] = [
    "video_open",
    "video_models",
    "video_timeline_verify",
    "video_generation_status",
    "video_generate_audio",
    "video_generate",
    "video_timeline_read",
    "video_timeline_edit",
    "video_motion_write",
    "video_motion_blocks",
    "video_motion_check",
    "video_timeline_look",
    "video_render_start",
    "video_render_status",
    "video_render_cancel",
    "video_media_probe",
    "video_media_transcribe",
    "video_media_frame",
    "video_media_import",
    "video_project_package",
];
pub const RELAY_REQUEST_ID_PREFIX: &str = "exec-mcp:";
pub const APP_READY_METHOD: &str = "exec-mcp/app-ready";
pub const APP_PROVIDER_ID: &str = "app";

pub const CREDENTIAL_SERVICE: &str = "com.exec.mcp.clients";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ExternalRequest {
    pub connection_id: String,
    pub workspace_path: String,
    pub toolsets: Vec<String>,
    #[serde(default)]
    pub read_only: bool,
}

impl ExternalRequest {
    pub fn valid(&self) -> bool {
        valid_id(&self.connection_id)
            && !self.workspace_path.trim().is_empty()
            && self.workspace_path.len() <= 4096
            && !self.workspace_path.contains('\0')
            && valid_toolsets(&self.toolsets)
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ExternalPolicy {
    pub toolsets: Vec<String>,
    pub allow_write: bool,
    pub allow_external: bool,
    pub personal_memory: bool,
}

impl ExternalPolicy {
    /// A failed inherited-policy lookup must never look like an unrestricted caller.
    pub fn deny_all() -> Self {
        Self {
            toolsets: Vec::new(),
            allow_write: false,
            allow_external: false,
            personal_memory: false,
        }
    }

    pub fn valid(&self) -> bool {
        valid_toolsets(&self.toolsets)
    }

    /// Request flags only narrow a stored grant. Unknown toolsets fail closed.
    pub fn restricted(&self, requested: &[String], read_only: bool) -> Option<Self> {
        if !self.valid() || !valid_toolsets(requested) {
            return None;
        }
        Some(Self {
            toolsets: requested
                .iter()
                .filter(|name| self.toolsets.contains(name))
                .cloned()
                .collect(),
            allow_write: self.allow_write && !read_only,
            allow_external: self.allow_external && !read_only,
            personal_memory: self.personal_memory,
        })
    }

    pub fn allows_tool(&self, tool: &ToolDescriptor) -> bool {
        let granted = toolset(&tool.name).is_some_and(|set| self.has(set))
            || (self.has("video") && VIDEO_TOOLS.contains(&tool.name.as_str()));
        if !self.valid() || !granted {
            return false;
        }
        // Overview may repair generated indexes, despite its discovery annotation.
        if tool.name == "memory_overview" && !self.allow_write {
            return false;
        }
        // Remember may purchase a cloud judge decision after local intake.
        if tool.name == "memory_remember" && !self.allow_external {
            return false;
        }
        match tool.effect {
            Effect::Read => true,
            Effect::Write => self.allow_write,
            Effect::External => self.allow_write && self.allow_external,
        }
    }

    pub fn has(&self, toolset: &str) -> bool {
        self.toolsets.iter().any(|value| value == toolset)
    }
}

pub fn valid_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
}

pub fn valid_toolsets(values: &[String]) -> bool {
    !values.is_empty()
        && values.len() <= TOOLSETS.len()
        && values.iter().enumerate().all(|(index, value)| {
            TOOLSETS.contains(&value.as_str()) && !values[..index].contains(value)
        })
}

/// Explicit membership prevents future provider tools becoming public accidentally.
pub fn toolset(name: &str) -> Option<&'static str> {
    if CANVAS_TOOLS.contains(&name) {
        return Some("canvas");
    }
    match name {
        "browser_open" | "browser_tabs" | "browser_close" | "browser_navigate" | "browser_read"
        | "browser_snapshot" | "browser_click" | "browser_type" | "browser_scroll"
        | "browser_press_key" => Some("browser"),
        "computer_open" | "computer_frame" | "computer_click" | "computer_type"
        | "computer_key" => Some("computer"),
        "artifact_list" | "artifact_open" | "artifact_read" | "artifact_write"
        | "artifact_patch" | "artifact_inspect" => Some("artifacts"),
        "memory_retrieve" | "memory_overview" | "memory_remember" => Some("memory"),
        "orchestration_status"
        | "orchestration_wait"
        | "orchestration_report"
        | "orchestration_catalog"
        | "orchestration_send"
        | "orchestration_delegate"
        | "orchestration_stop"
        | "orchestration_lease" => Some("swarm"),
        _ => None,
    }
}

#[cfg(test)]
#[path = "external_tests.rs"]
mod tests;
