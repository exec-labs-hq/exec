//! Local command channel for the QA process. One bounded request per socket.

use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

use crate::computer::{ComputerState, DisplayGeometry};

use super::native::{self, Input, WindowInfo};

const MAX_REQUEST_BYTES: usize = 4096;
const FRAME_LIFETIME: Duration = Duration::from_secs(10);
const SOCKET_TIMEOUT: Duration = Duration::from_secs(3);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    token: String,
    op: String,
    label: Option<String>,
    pid: Option<u32>,
    window_number: Option<i64>,
    frame_id: Option<u64>,
    x: Option<f64>,
    y: Option<f64>,
    x2: Option<f64>,
    y2: Option<f64>,
    text: Option<String>,
    delta: Option<f64>,
}

struct FrameLease {
    id: u64,
    label: String,
    info: WindowInfo,
    captured: Instant,
}

struct Session {
    app: AppHandle,
    display: DisplayGeometry,
    root: PathBuf,
    token: String,
    next_frame: u64,
    lease: Option<FrameLease>,
}

struct SocketFile(PathBuf);

impl Drop for SocketFile {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

pub(super) fn start(app: AppHandle, display: DisplayGeometry) -> Result<(), String> {
    let root = app
        .path()
        .app_data_dir()
        .map_err(|_| "QA data directory unavailable")?;
    fs::create_dir_all(&root).map_err(|_| "QA data directory creation failed")?;
    let token = format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    );
    write_private(&root.join("qa.token"), token.as_bytes())?;
    let socket_path = root.join("qa.sock");
    if socket_path.exists() {
        fs::remove_file(&socket_path).map_err(|_| "QA stale socket removal failed")?;
    }
    let listener = UnixListener::bind(&socket_path).map_err(|_| "QA socket bind failed")?;
    fs::set_permissions(&socket_path, fs::Permissions::from_mode(0o600))
        .map_err(|_| "QA socket permission failed")?;
    std::thread::spawn(move || {
        let _socket_file = SocketFile(socket_path);
        let mut session = Session {
            app: app.clone(),
            display,
            root,
            token,
            next_frame: 1,
            lease: None,
        };
        for connection in listener.incoming() {
            match connection {
                Ok(mut stream) => {
                    let response = handle_stream(&mut session, &mut stream);
                    let _ = stream.write_all(response.to_string().as_bytes());
                    let _ = stream.write_all(b"\n");
                }
                Err(error) => {
                    tracing::warn!(target: "qa", kind = ?error.kind(), "socket accept failed");
                    app.exit(1);
                    break;
                }
            }
        }
    });
    Ok(())
}

fn write_private(path: &Path, content: &[u8]) -> Result<(), String> {
    let mut file = OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open(path)
        .map_err(|_| "QA private file creation failed")?;
    file.set_permissions(fs::Permissions::from_mode(0o600))
        .map_err(|_| "QA private file permission failed")?;
    file.write_all(content)
        .map_err(|_| "QA private file write failed".to_owned())
}

fn handle_stream(session: &mut Session, stream: &mut UnixStream) -> Value {
    let _ = stream.set_read_timeout(Some(SOCKET_TIMEOUT));
    let mut bytes = Vec::with_capacity(256);
    for _ in 0..MAX_REQUEST_BYTES {
        let mut byte = [0_u8; 1];
        match stream.read(&mut byte) {
            Ok(1) if byte[0] == b'\n' => break,
            Ok(1) => bytes.push(byte[0]),
            _ => return json!({ "ok": false, "error": "QA request incomplete" }),
        }
    }
    if bytes.len() == MAX_REQUEST_BYTES {
        return json!({ "ok": false, "error": "QA request too large" });
    }
    let Ok(request) = serde_json::from_slice::<Request>(&bytes) else {
        return json!({ "ok": false, "error": "QA request invalid" });
    };
    if request.token != session.token {
        return json!({ "ok": false, "error": "QA authorization failed" });
    }
    match session.handle(request) {
        Ok(value) => json!({ "ok": true, "result": value }),
        Err(error) => json!({ "ok": false, "error": error }),
    }
}

impl Session {
    fn verify_display(&self) -> Result<(), String> {
        let state = self
            .app
            .try_state::<ComputerState>()
            .ok_or("QA display manager unavailable")?;
        let live = state.display_geometry();
        if !live.is_virtual || !live.is_ready() || live.display_id != self.display.display_id {
            return Err("QA virtual display changed".into());
        }
        Ok(())
    }

    fn visible_window(&self, label: Option<&str>) -> Result<(String, WindowInfo), String> {
        self.verify_display()?;
        for label in super::window_policy::candidate_labels(label)? {
            if let Ok(info) = native::info(&self.app, &label) {
                if info.visible && info.contained && info.display_id == self.display.display_id {
                    return Ok((label, info));
                }
            }
        }
        Err("QA window is not visible on its virtual display".into())
    }

    fn handle(&mut self, request: Request) -> Result<Value, String> {
        match request.op.as_str() {
            "status" => {
                let (label, info) = self.visible_window(request.label.as_deref())?;
                Ok(
                    json!({ "pid": std::process::id(), "label": label, "window": info,
                    "displayId": self.display.display_id,
                    "screenCaptureGranted": core_graphics::access::ScreenCaptureAccess.preflight() }),
                )
            }
            "capture" => self.capture(request.label.as_deref()),
            "click" | "type" | "scroll" | "drag" => self.action(request),
            "smokeFixture" if !super::dev_attach_enabled() => {
                self.fixture(request.label.as_deref(), false)
            }
            "clearFixture" if !super::dev_attach_enabled() => {
                self.fixture(request.label.as_deref(), true)
            }
            _ => Err("QA operation invalid".into()),
        }
    }

    fn capture(&mut self, label: Option<&str>) -> Result<Value, String> {
        let (label, before) = self.visible_window(label)?;
        let view = crate::ui_webview::find(&self.app, &label).ok_or("QA app view unavailable")?;
        let image = tauri::async_runtime::block_on(crate::browser::snapshot_image(
            &view,
            crate::browser::SnapshotFormat::Png,
        ))?;
        let (image_width, image_height) = (image.width, image.height);
        let image = image.bytes;
        let (_, after) = self.visible_window(Some(&label))?;
        if before.window_number != after.window_number
            || before.view_x != after.view_x
            || before.view_y != after.view_y
            || after.screen_width <= 0.0
            || after.screen_height <= 0.0
            || after.view_width <= 0.0
            || after.view_height <= 0.0
            || image_width == 0
            || image_height == 0
        {
            return Err("QA window changed during capture".into());
        }
        let scale_x = image_width as f64 / after.view_width;
        let scale_y = image_height as f64 / after.view_height;
        if (scale_x - scale_y).abs() > 0.01 {
            return Err("QA captured window does not match its viewport".into());
        }
        let view_rect = json!({
            "x": 0,
            "y": 0,
            "width": after.view_width * scale_x,
            "height": after.view_height * scale_y,
        });
        let path = self.root.join("qa-frame.png");
        write_private(&path, &image)?;
        let id = self.next_frame;
        self.next_frame = self.next_frame.saturating_add(1);
        self.lease = Some(FrameLease {
            id,
            label: label.clone(),
            info: after,
            captured: Instant::now(),
        });
        Ok(
            json!({ "pid": std::process::id(), "label": label, "window": after,
            "displayId": self.display.display_id, "frameId": id, "path": path, "captureSource": "webview",
            "imageWidth": image_width, "imageHeight": image_height,
            "viewRect": view_rect }),
        )
    }

    fn action(&mut self, request: Request) -> Result<Value, String> {
        let lease = self.lease.take().ok_or("QA action needs a fresh frame")?;
        if lease.captured.elapsed() > FRAME_LIFETIME
            || request.frame_id != Some(lease.id)
            || request.pid != Some(std::process::id())
            || request.window_number != Some(lease.info.window_number)
            || request.label.as_deref() != Some(lease.label.as_str())
        {
            return Err("QA action target or frame changed".into());
        }
        let (_, current) = self.visible_window(Some(&lease.label))?;
        if current.window_number != lease.info.window_number
            || current.display_id != lease.info.display_id
            || current.view_width != lease.info.view_width
            || current.view_height != lease.info.view_height
            || current.view_x != lease.info.view_x
            || current.view_y != lease.info.view_y
            || current.screen_width != lease.info.screen_width
            || current.screen_height != lease.info.screen_height
        {
            return Err("QA window changed after capture".into());
        }
        let x = request.x.filter(|x| x.is_finite()).ok_or("QA x invalid")?;
        let y = request.y.filter(|y| y.is_finite()).ok_or("QA y invalid")?;
        let input = match request.op.as_str() {
            "click" => Input::Click { x, y },
            "type" => {
                let text = request.text.ok_or("QA text missing")?;
                if text.is_empty() || text.len() > 512 {
                    return Err("QA text length invalid".into());
                }
                Input::Type { x, y, text }
            }
            "scroll" => Input::Scroll {
                x,
                y,
                delta: request.delta.ok_or("QA scroll delta missing")?,
            },
            "drag" => native::drag_input(x, y, request.x2, request.y2)?,
            _ => return Err("QA operation invalid".into()),
        };
        native::send(&self.app, &lease.label, input, current)?;
        Ok(json!({ "applied": true }))
    }
}

mod fixture;
#[cfg(test)]
mod tests;
