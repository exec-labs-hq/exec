//! Supervised headless Node `studio/host.mjs` client with `BlobExchange` decoding.

use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{self, Receiver};
use std::sync::Mutex;
use std::time::Duration;

use exec_mcp_protocol::tool::{ErrorCode, ToolError};
use serde_json::{json, Value};

const MAX_EXCHANGE_BYTES: u64 = 32 * 1024 * 1024;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);

struct HostProcess {
    child: Child,
    stdin: ChildStdin,
    rx: Receiver<Value>,
    next_id: u64,
}

impl HostProcess {
    fn shutdown(&mut self) {
        let _ = writeln!(self.stdin, "{{\"t\":\"shutdown\"}}");
        let _ = self.stdin.flush();
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Drop for HostProcess {
    fn drop(&mut self) {
        self.shutdown();
    }
}

pub struct StudioHostClient {
    launch: Option<(PathBuf, PathBuf, bool)>,
    proc: Mutex<Option<HostProcess>>,
}

impl StudioHostClient {
    pub fn discover() -> Self {
        Self {
            launch: resolve_launch(),
            proc: Mutex::new(None),
        }
    }

    pub fn is_available(&self) -> bool {
        self.launch.is_some()
    }

    pub fn call(&self, op: &str, args: Value, blob_dir: Option<&Path>) -> Result<Value, ToolError> {
        let Some((node_bin, studio_dir, disable_webstorage)) = &self.launch else {
            return Err(ToolError::new(
                ErrorCode::Internal,
                "Headless Studio runtime is unavailable.",
            ));
        };
        let mut guard = self.proc.lock().unwrap_or_else(|p| p.into_inner());
        let alive = guard
            .as_mut()
            .and_then(|hp| hp.child.try_wait().ok())
            .is_some_and(|st| st.is_none());
        if !alive {
            *guard = Some(spawn_host(node_bin, studio_dir, *disable_webstorage)?);
        }
        let hp = guard.as_mut().expect("spawned host");
        hp.next_id += 1;
        let req_id = hp.next_id;
        let line = serde_json::to_string(&json!({
            "t": "req",
            "id": req_id,
            "op": op,
            "deadlineMs": REQUEST_TIMEOUT.as_millis() as u64,
            "args": args,
        }))
        .map_err(|_| ToolError::new(ErrorCode::Internal, "Studio request serialize failed."))?;
        if writeln!(hp.stdin, "{line}").is_err() || hp.stdin.flush().is_err() {
            *guard = None;
            return Err(ToolError::new(
                ErrorCode::ToolFailed,
                "Studio host closed its input stream.",
            ));
        }

        loop {
            match hp.rx.recv_timeout(REQUEST_TIMEOUT) {
                Ok(msg) => {
                    if msg.get("t").and_then(Value::as_str) != Some("res") {
                        continue;
                    }
                    if msg.get("id").and_then(Value::as_u64) != Some(req_id) {
                        continue;
                    }
                    if msg.get("ok").and_then(Value::as_bool) == Some(true) {
                        let val = msg.get("value").cloned().unwrap_or(Value::Null);
                        return decode_blob_exchange(val, blob_dir);
                    }
                    let err_msg = msg
                        .pointer("/error/message")
                        .and_then(Value::as_str)
                        .unwrap_or("Canvas operation failed.");
                    let code = match msg.pointer("/error/code").and_then(Value::as_str) {
                        Some("invalid_arguments") => ErrorCode::InvalidArguments,
                        Some("not_found") => ErrorCode::NotFound,
                        Some("conflict" | "not_allowed") => ErrorCode::NotAllowed,
                        _ => ErrorCode::ToolFailed,
                    };
                    return Err(ToolError::new(code, err_msg));
                }
                Err(_) => {
                    *guard = None;
                    return Err(ToolError::new(ErrorCode::Timeout, "Canvas host timed out."));
                }
            }
        }
    }
}

fn decode_blob_exchange(val: Value, blob_dir: Option<&Path>) -> Result<Value, ToolError> {
    let (Some(file), Some(_proj), Some(bytes)) = (
        val.get("file").and_then(Value::as_str),
        val.get("projectId").and_then(Value::as_str),
        val.get("bytes").and_then(Value::as_u64),
    ) else {
        return Ok(val);
    };
    if bytes == 0 || bytes > MAX_EXCHANGE_BYTES || file.contains('/') || file.contains('\\') {
        return Err(ToolError::new(
            ErrorCode::ToolFailed,
            "Invalid Studio blob exchange descriptor.",
        ));
    }
    let dir = blob_dir
        .ok_or_else(|| ToolError::new(ErrorCode::Internal, "Missing blob exchange directory."))?;
    let path = dir.join(file);
    let raw = fs::read(&path)
        .map_err(|_| ToolError::new(ErrorCode::ToolFailed, "Could not read Studio blob output."))?;
    let _ = fs::remove_file(&path);
    serde_json::from_slice(&raw)
        .map_err(|_| ToolError::new(ErrorCode::ToolFailed, "Corrupt Studio blob output."))
}

fn spawn_host(
    node_bin: &Path,
    studio_dir: &Path,
    disable_webstorage: bool,
) -> Result<HostProcess, ToolError> {
    let mut cmd = Command::new(node_bin);
    if disable_webstorage {
        cmd.arg("--no-experimental-webstorage");
    }
    cmd.arg(studio_dir.join("host.mjs"))
        .current_dir(studio_dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = cmd.spawn().map_err(|_| {
        ToolError::new(ErrorCode::Internal, "Failed to start headless Studio host.")
    })?;
    let stdin = child
        .stdin
        .take()
        .ok_or_else(|| ToolError::new(ErrorCode::Internal, "Missing Studio stdin."))?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| ToolError::new(ErrorCode::Internal, "Missing Studio stdout."))?;
    if let Some(mut stderr) = child.stderr.take() {
        std::thread::spawn(move || {
            let mut sink = [0u8; 4096];
            while let Ok(n) = stderr.read(&mut sink) {
                if n == 0 {
                    break;
                }
            }
        });
    }
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        let mut line = String::new();
        while reader.read_line(&mut line).ok().is_some_and(|n| n > 0) {
            if let Ok(val) = serde_json::from_str::<Value>(line.trim()) {
                if tx.send(val).is_err() {
                    break;
                }
            }
            line.clear();
        }
    });
    Ok(HostProcess {
        child,
        stdin,
        rx,
        next_id: 0,
    })
}

fn resolve_launch() -> Option<(PathBuf, PathBuf, bool)> {
    let mut candidates = Vec::new();
    if let Some(studio) = crate::assets::resolved_studio_resource_dir() {
        let parent_node = studio.parent().map(|p| p.join("node"));
        candidates.push((parent_node, studio));
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(prefix) = exe.parent().and_then(Path::parent) {
            let harness = prefix.join("lib").join("exec-harness");
            candidates.push((Some(harness.join("node")), harness.join("studio")));
        }
    }
    let dev_studio = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../../packages/studio/dist");
    if let Ok(canon) = dev_studio.canonicalize() {
        candidates.push((None, canon));
    }
    for (paired_node, studio_dir) in candidates {
        if !studio_dir.join("host.mjs").is_file() {
            continue;
        }
        let node = paired_node
            .filter(|n| n.is_file())
            .or_else(|| {
                std::env::var_os("EXEC_HARNESS_NODE_BINARY")
                    .map(PathBuf::from)
                    .filter(|n| n.is_file())
            })
            .or_else(|| crate::linux_media::resolve_bin("NODE_BINARY", &["node"]).ok())?;
        let major = Command::new(&node)
            .arg("--version")
            .output()
            .ok()
            .and_then(|o| {
                String::from_utf8_lossy(&o.stdout)
                    .trim()
                    .trim_start_matches('v')
                    .split('.')
                    .next()?
                    .parse::<u32>()
                    .ok()
            })
            .unwrap_or(22);
        return Some((node, studio_dir, major >= 25));
    }
    None
}
