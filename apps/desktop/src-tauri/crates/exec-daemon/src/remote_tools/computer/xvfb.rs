//! Isolated `Xvfb` (`:99`..`:199`) lifecycle, `0600` Xauthority setup, `xdotool`, and descriptors.

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::os::unix::fs::OpenOptionsExt;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Stdio};
use std::time::Duration;

use exec_mcp_protocol::tool::{Effect, ErrorCode, ToolClass, ToolDescriptor, ToolError};
use serde_json::{json, Value};

use super::policy::scoped_display_command;
use crate::linux_media::{resolve_bin, terminate_process_group};

pub const WIDTH: u32 = 1280;
pub const HEIGHT: u32 = 800;
pub const MAX_TEXT_CHARS: usize = 1000;

pub(super) struct PrivateXvfb {
    pub display: String,
    pub xauthority: PathBuf,
    pub home: tempfile::TempDir,
    pub child: Option<Child>,
    pub pid: Option<u32>,
    pub app_child: Option<(Child, u32)>,
    pub _app_profile: Option<tempfile::TempDir>,
}

impl Drop for PrivateXvfb {
    fn drop(&mut self) {
        self.teardown();
    }
}

impl PrivateXvfb {
    pub fn teardown(&mut self) {
        if let Some((mut app_c, app_pid)) = self.app_child.take() {
            terminate_process_group(&mut app_c, app_pid);
        }
        self._app_profile = None;
        if let (Some(mut child), Some(pid)) = (self.child.take(), self.pid.take()) {
            terminate_process_group(&mut child, pid);
        }
        let _ = fs::remove_file(&self.xauthority);
    }
}

pub fn prerequisite_error() -> Option<String> {
    let mut missing = Vec::new();
    if resolve_bin("EXEC_XVFB_BIN", &["Xvfb"]).is_err() {
        missing.push("Xvfb");
    }
    if resolve_bin("EXEC_XDOTOOL_BIN", &["xdotool"]).is_err() {
        missing.push("xdotool");
    }
    let has_capture = resolve_bin("EXEC_IMAGEMAGICK_IMPORT_BIN", &["import"]).is_ok()
        || resolve_bin("EXEC_FFMPEG_BIN", &["ffmpeg"]).is_ok();
    if !has_capture {
        missing.push("ffmpeg or ImageMagick import");
    }
    (!missing.is_empty()).then(|| {
        format!(
            "Linux private-display computer use is unavailable on this host (missing: {}). Install xvfb, xdotool, and ffmpeg on the host.",
            missing.join(", ")
        )
    })
}

fn encode_xauthority_record(display_num: u16, cookie: &[u8; 16]) -> Vec<u8> {
    let num_str = display_num.to_string();
    let name = b"MIT-MAGIC-COOKIE-1";
    let mut out = Vec::with_capacity(48);
    out.extend_from_slice(&0xFFFFu16.to_be_bytes());
    out.extend_from_slice(&0u16.to_be_bytes());
    out.extend_from_slice(&(num_str.len() as u16).to_be_bytes());
    out.extend_from_slice(num_str.as_bytes());
    out.extend_from_slice(&(name.len() as u16).to_be_bytes());
    out.extend_from_slice(name);
    out.extend_from_slice(&(cookie.len() as u16).to_be_bytes());
    out.extend_from_slice(cookie);
    out
}

pub fn validate_private_display(display: &str) -> Result<u16, String> {
    let num = display
        .strip_prefix(':')
        .and_then(|s| s.split('.').next())
        .and_then(|s| s.parse::<u16>().ok())
        .ok_or_else(|| "Display must be formatted as ':<number>'.".to_owned())?;
    (99..=199).contains(&num).then_some(num).ok_or_else(|| {
        format!(
            "Refusing non-private display '{display}': only isolated ':99'..':199' displays are permitted."
        )
    })
}

pub(super) fn spawn_private_xvfb(storage_root: &Path) -> Result<PrivateXvfb, ToolError> {
    if let Some(reason) = prerequisite_error() {
        return Err(ToolError::new(ErrorCode::ProviderUnavailable, reason));
    }
    fs::create_dir_all(storage_root).map_err(|_| {
        ToolError::new(
            ErrorCode::ToolFailed,
            "Could not create computer directory.",
        )
    })?;
    let display_num = (99u16..=199)
        .find(|n| !Path::new(&format!("/tmp/.X{n}-lock")).exists())
        .ok_or_else(|| {
            ToolError::new(
                ErrorCode::Busy,
                "No isolated virtual display slot (:99..:199) is free.",
            )
        })?;
    let display = format!(":{display_num}");
    validate_private_display(&display).map_err(|m| ToolError::new(ErrorCode::NotAllowed, m))?;

    let home = tempfile::Builder::new()
        .prefix("display-")
        .tempdir_in(storage_root)
        .map_err(|_| {
            ToolError::new(
                ErrorCode::ToolFailed,
                "Could not prepare a private display.",
            )
        })?;
    let xauth_path = home.path().join("xauthority");
    let mut cookie = [0u8; 16];
    getrandom::getrandom(&mut cookie).map_err(|_| {
        ToolError::new(
            ErrorCode::ToolFailed,
            "Could not secure the private display.",
        )
    })?;
    let xauth_bytes = encode_xauthority_record(display_num, &cookie);
    OpenOptions::new()
        .create_new(true)
        .write(true)
        .mode(0o600)
        .open(&xauth_path)
        .and_then(|mut f| f.write_all(&xauth_bytes))
        .map_err(|_| {
            ToolError::new(
                ErrorCode::ToolFailed,
                "Could not create 0600 Xauthority file.",
            )
        })?;

    let xvfb_bin = resolve_bin("EXEC_XVFB_BIN", &["Xvfb"]).map_err(|_| {
        let _ = fs::remove_file(&xauth_path);
        ToolError::new(
            ErrorCode::ProviderUnavailable,
            "Xvfb is not installed on this Linux host.",
        )
    })?;
    let child = scoped_display_command(&xvfb_bin, &display, &xauth_path, home.path())
        .args([
            &display,
            "-screen",
            "0",
            "1280x800x24",
            "-nolisten",
            "tcp",
            "-noreset",
            "-auth",
        ])
        .arg(&xauth_path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .process_group(0)
        .spawn()
        .map_err(|_| {
            let _ = fs::remove_file(&xauth_path);
            ToolError::new(ErrorCode::ProviderUnavailable, "Failed to start Xvfb.")
        })?;
    let pid = child.id();
    std::thread::sleep(Duration::from_millis(60));
    Ok(PrivateXvfb {
        display,
        xauthority: xauth_path,
        home,
        child: Some(child),
        pid: Some(pid),
        app_child: None,
        _app_profile: None,
    })
}

pub(super) fn run_xdotool(display: &str, xauth: &Path, args: &[&str]) -> Result<(), String> {
    let bin = resolve_bin("EXEC_XDOTOOL_BIN", &["xdotool"]).map_err(|e| e.message)?;
    run_bound_display(&bin, display, xauth, args)
}

pub(super) fn run_bound_display(
    bin: &Path,
    display: &str,
    xauth: &Path,
    args: &[&str],
) -> Result<(), String> {
    validate_private_display(display)?;
    let home = xauth
        .parent()
        .ok_or_else(|| "Display path is unavailable.".to_owned())?;
    let mut child = scoped_display_command(bin, display, xauth, home)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .process_group(0)
        .spawn()
        .map_err(|_| "Failed to start display helper.".to_owned())?;
    let pid = child.id();
    let deadline = std::time::Instant::now() + Duration::from_secs(10);
    loop {
        match child.try_wait() {
            Ok(Some(s)) if s.success() => return Ok(()),
            Ok(Some(_)) => return Err("Display input command failed.".to_owned()),
            Ok(None) if std::time::Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(10))
            }
            _ => {
                terminate_process_group(&mut child, pid);
                return Err("Display command timed out.".to_owned());
            }
        }
    }
}

pub fn computer_descriptors() -> Vec<ToolDescriptor> {
    let mk = |name: &str, desc: &str, props: Value, req: &[&str], effect: Effect| ToolDescriptor {
        name: name.to_owned(),
        title: None,
        description: desc.to_owned(),
        input_schema: json!({
            "type": "object",
            "properties": props,
            "required": req,
            "additionalProperties": false,
        }),
        effect,
        timeout_ms: Some(30_000),
        max_in_flight: None,
        class: ToolClass::Call,
        scope: None,
    };
    vec![
        mk(
            "computer_open",
            "Open a Linux application on Exec's isolated private Xvfb display.",
            json!({ "app": { "type": "string" } }),
            &["app"],
            Effect::External,
        ),
        mk(
            "computer_frame",
            "Capture the isolated private display as a PNG image.",
            json!({}),
            &[],
            Effect::Read,
        ),
        mk(
            "computer_click",
            "Click at (x, y) on the isolated private display.",
            json!({ "x": { "type": "number" }, "y": { "type": "number" } }),
            &["x", "y"],
            Effect::External,
        ),
        mk(
            "computer_type",
            "Type text into the application on the isolated private display.",
            json!({ "text": { "type": "string", "maxLength": MAX_TEXT_CHARS } }),
            &["text"],
            Effect::External,
        ),
        mk(
            "computer_key",
            "Press a key on the isolated private display.",
            json!({ "key": { "type": "string" } }),
            &["key"],
            Effect::External,
        ),
    ]
}
