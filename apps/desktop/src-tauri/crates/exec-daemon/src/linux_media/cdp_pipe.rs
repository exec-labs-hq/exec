//! Headless Chromium `--remote-debugging-pipe` client (fds 3 & 4, NUL-delimited JSON, zero TCP port).

use std::fs;
use std::io::{Read, Write};
use std::os::fd::FromRawFd;
use std::os::unix::fs::PermissionsExt;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{self, Receiver};
use std::time::Instant;

use serde_json::{json, Value};

use super::{resolve_bin, terminate_process_group, MediaError};

const MAX_CDP_FRAME_BYTES: usize = 16 * 1024 * 1024;

pub fn should_disable_chromium_sandbox() -> bool {
    let sysctl_true = |p: &str, v: &str| fs::read_to_string(p).ok().is_some_and(|s| s.trim() == v);
    std::env::var("EXEC_CHROMIUM_NO_SANDBOX").ok().as_deref() == Some("1")
        || Path::new("/.dockerenv").exists()
        || Path::new("/run/.containerenv").exists()
        || Path::new("/run/systemd/container").exists()
        || std::env::var_os("container").is_some()
        || std::env::var_os("KUBERNETES_SERVICE_HOST").is_some()
        || unsafe { libc::geteuid() == 0 }
        || sysctl_true(
            "/proc/sys/kernel/apparmor_restrict_unprivileged_userns",
            "1",
        )
        || sysctl_true("/proc/sys/kernel/unprivileged_userns_clone", "0")
}

pub fn chromium_temp_dir() -> Result<tempfile::TempDir, MediaError> {
    if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
        let snap_root = home.join("snap/chromium");
        let is_snap = snap_root.exists()
            || resolve_bin(
                "EXEC_CHROMIUM_BIN",
                &[
                    "chromium",
                    "chromium-browser",
                    "google-chrome",
                    "google-chrome-stable",
                ],
            )
            .ok()
            .is_some_and(|b| {
                b.to_string_lossy().contains("/snap/")
                    || fs::read_to_string(&b).ok().is_some_and(|s| {
                        s.contains("snap run chromium") || s.contains("/snap/bin/chromium")
                    })
            });
        if is_snap {
            let base = snap_root.join("common/exec-cdp");
            if fs::create_dir_all(&base).is_ok() {
                let _ = fs::set_permissions(&base, fs::Permissions::from_mode(0o700));
                return tempfile::Builder::new()
                    .prefix("cdp-")
                    .tempdir_in(&base)
                    .map_err(|_| {
                        MediaError::failed("io_error", "Could not allocate Snap CDP dir.")
                    });
            }
        }
    }
    tempfile::tempdir().map_err(|_| MediaError::failed("io_error", "Could not allocate temp dir."))
}

pub struct PipeCdpClient {
    child: Child,
    pid: u32,
    writer: fs::File,
    rx: Receiver<Value>,
    next_id: u64,
    _profile: tempfile::TempDir,
}

impl Drop for PipeCdpClient {
    fn drop(&mut self) {
        terminate_process_group(&mut self.child, self.pid);
    }
}

impl PipeCdpClient {
    pub fn launch(width: u32, height: u32, extra_args: &[String]) -> Result<Self, MediaError> {
        let bin = resolve_bin(
            "EXEC_CHROMIUM_BIN",
            &[
                "chromium",
                "chromium-browser",
                "google-chrome",
                "google-chrome-stable",
            ],
        )?;
        let profile = chromium_temp_dir()?;
        let (mut in_pipe, mut out_pipe) = ([0; 2], [0; 2]);
        if unsafe { libc::pipe(in_pipe.as_mut_ptr()) } != 0 {
            return Err(MediaError::failed(
                "io_error",
                "Could not open CDP write pipe.",
            ));
        }
        if unsafe { libc::pipe(out_pipe.as_mut_ptr()) } != 0 {
            unsafe {
                libc::close(in_pipe[0]);
                libc::close(in_pipe[1]);
            }
            return Err(MediaError::failed(
                "io_error",
                "Could not open CDP read pipe.",
            ));
        }
        unsafe {
            libc::fcntl(in_pipe[1], libc::F_SETFD, libc::FD_CLOEXEC);
            libc::fcntl(out_pipe[0], libc::F_SETFD, libc::FD_CLOEXEC);
        }
        let (child_fd3, child_fd4) = (in_pipe[0], out_pipe[1]);
        let mut args: Vec<String> = [
            "--headless=new",
            "--disable-gpu",
            "--disable-dev-shm-usage",
            "--hide-scrollbars",
            "--mute-audio",
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-background-networking",
            "--disable-extensions",
            "--disable-sync",
            "--remote-debugging-pipe",
        ]
        .into_iter()
        .map(str::to_owned)
        .collect();
        args.push(format!("--user-data-dir={}", profile.path().display()));
        args.push(format!("--window-size={width},{height}"));
        if should_disable_chromium_sandbox() {
            args.push("--no-sandbox".to_owned());
        }
        args.extend_from_slice(extra_args);

        let mut cmd = Command::new(&bin);
        cmd.args(&args)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .process_group(0);
        unsafe {
            cmd.pre_exec(move || {
                if child_fd3 != 3 {
                    if libc::dup2(child_fd3, 3) < 0 {
                        return Err(std::io::Error::last_os_error());
                    }
                    libc::close(child_fd3);
                } else {
                    libc::fcntl(3, libc::F_SETFD, 0);
                }
                if child_fd4 != 4 {
                    if libc::dup2(child_fd4, 4) < 0 {
                        return Err(std::io::Error::last_os_error());
                    }
                    libc::close(child_fd4);
                } else {
                    libc::fcntl(4, libc::F_SETFD, 0);
                }
                Ok(())
            });
        }
        let spawned = cmd.spawn();
        unsafe {
            libc::close(child_fd3);
            libc::close(child_fd4);
        }
        let child = match spawned {
            Ok(c) => c,
            Err(_) => {
                unsafe {
                    libc::close(in_pipe[1]);
                    libc::close(out_pipe[0]);
                }
                return Err(MediaError::unavailable(
                    "Failed to launch headless Chromium.",
                ));
            }
        };
        let pid = child.id();
        let writer = unsafe { fs::File::from_raw_fd(in_pipe[1]) };
        let mut reader = unsafe { fs::File::from_raw_fd(out_pipe[0]) };
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            let (mut buf, mut chunk) = (Vec::with_capacity(4096), [0u8; 8192]);
            while let Ok(n) = reader.read(&mut chunk) {
                if n == 0 {
                    break;
                }
                for &b in &chunk[..n] {
                    if b == 0 {
                        if !buf.is_empty() {
                            if let Ok(msg) = serde_json::from_slice::<Value>(&buf) {
                                let _ = tx.send(msg);
                            }
                            buf.clear();
                        }
                    } else if buf.len() < MAX_CDP_FRAME_BYTES {
                        buf.push(b);
                    }
                }
            }
        });
        Ok(Self {
            child,
            pid,
            writer,
            rx,
            next_id: 1,
            _profile: profile,
        })
    }

    pub fn call(
        &mut self,
        method: &str,
        params: Value,
        session_id: Option<&str>,
        deadline: Instant,
        mut on_event: impl FnMut(&Value),
    ) -> Result<Value, MediaError> {
        let id = self.next_id;
        self.next_id += 1;
        let mut msg = json!({ "id": id, "method": method, "params": params });
        if let Some(sid) = session_id {
            msg["sessionId"] = json!(sid);
        }
        let mut bytes = serde_json::to_vec(&msg)
            .map_err(|_| MediaError::failed("internal", "Could not encode CDP message."))?;
        bytes.push(0);
        self.writer
            .write_all(&bytes)
            .and_then(|_| self.writer.flush())
            .map_err(|_| MediaError::failed("browser_failed", "CDP pipe closed unexpectedly."))?;
        loop {
            let rem = deadline.saturating_duration_since(Instant::now());
            if rem.is_zero() {
                return Err(MediaError::failed(
                    "timeout",
                    "Chromium CDP call timed out.",
                ));
            }
            let frame = self
                .rx
                .recv_timeout(rem)
                .map_err(|_| MediaError::failed("timeout", "Chromium CDP pipe did not answer."))?;
            if frame.get("id").and_then(Value::as_u64) == Some(id) {
                if let Some(err) = frame.get("error") {
                    let message = err
                        .get("message")
                        .and_then(Value::as_str)
                        .unwrap_or("CDP error");
                    return Err(MediaError::failed("browser_failed", message));
                }
                return Ok(frame.get("result").cloned().unwrap_or_else(|| json!({})));
            }
            on_event(&frame);
        }
    }
}
