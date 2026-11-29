//! Bounded process-group supervisor and binary resolution for `linux_media`.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const STDERR_TAIL_BYTES: usize = 8 * 1024;
const POLL_INTERVAL: Duration = Duration::from_millis(10);
const KILL_GRACE: Duration = Duration::from_millis(150);

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MediaError {
    pub code: &'static str,
    pub message: String,
}

impl MediaError {
    pub fn invalid(message: impl Into<String>) -> Self {
        Self {
            code: "invalid_request",
            message: message.into(),
        }
    }

    pub fn unavailable(message: impl Into<String>) -> Self {
        Self {
            code: "engine_unavailable",
            message: message.into(),
        }
    }

    pub fn failed(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
}

#[derive(Debug)]
pub struct CommandOutput {
    pub status: i32,
    pub stdout: Vec<u8>,
    pub stderr: String,
}

pub fn validate_path_arg<'a>(raw: &'a str, label: &str) -> Result<&'a Path, MediaError> {
    if raw.trim().is_empty() || raw.contains('\0') || raw.len() > 4096 {
        return Err(MediaError::invalid(format!("Invalid {label} path.")));
    }
    Ok(Path::new(raw))
}

pub fn resolve_bin(env_key: &str, candidates: &[&str]) -> Result<PathBuf, MediaError> {
    if let Some(override_bin) = std::env::var_os(env_key) {
        let path = PathBuf::from(override_bin);
        return path.is_file().then_some(path).ok_or_else(|| {
            MediaError::unavailable(format!("Configured binary in {env_key} was not found."))
        });
    }
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|raw| std::env::split_paths(&raw).collect())
        .unwrap_or_default();
    dirs.extend(
        [
            "/usr/bin",
            "/usr/local/bin",
            "/opt/homebrew/bin",
            "/snap/bin",
        ]
        .map(PathBuf::from),
    );
    for name in candidates {
        if let Some(found) = dirs.iter().map(|d| d.join(name)).find(|p| p.is_file()) {
            return Ok(found);
        }
    }
    Err(MediaError::unavailable(format!(
        "Required media tool ({}) is not installed on this host.",
        candidates.first().copied().unwrap_or("binary")
    )))
}

pub fn terminate_process_group(child: &mut std::process::Child, pid: u32) {
    #[cfg(unix)]
    unsafe {
        let _ = libc::kill(-(pid as libc::pid_t), libc::SIGTERM);
    }
    let grace = Instant::now() + KILL_GRACE;
    while Instant::now() < grace {
        if matches!(child.try_wait(), Ok(Some(_))) {
            return;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    #[cfg(unix)]
    unsafe {
        let _ = libc::kill(-(pid as libc::pid_t), libc::SIGKILL);
    }
    let _ = child.kill();
    let reap = Instant::now() + Duration::from_millis(100);
    while Instant::now() < reap && !matches!(child.try_wait(), Ok(Some(_))) {
        std::thread::sleep(Duration::from_millis(5));
    }
}

pub fn run_bounded(
    bin: &Path,
    args: &[String],
    timeout: Duration,
    max_stdout: usize,
) -> Result<CommandOutput, MediaError> {
    let mut cmd = Command::new(bin);
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    let mut child = cmd
        .spawn()
        .map_err(|_| MediaError::unavailable("Failed to start media subprocess."))?;
    let pid = child.id();
    let mut stdout_pipe = child
        .stdout
        .take()
        .ok_or_else(|| MediaError::failed("internal", "Missing stdout pipe."))?;
    let mut stderr_pipe = child
        .stderr
        .take()
        .ok_or_else(|| MediaError::failed("internal", "Missing stderr pipe."))?;

    let out_handle = std::thread::spawn(move || {
        let (mut buf, mut chunk) = (Vec::new(), [0u8; 8192]);
        while let Ok(n) = stdout_pipe.read(&mut chunk) {
            if n == 0 {
                break;
            }
            let space = max_stdout.saturating_sub(buf.len());
            if space > 0 {
                buf.extend_from_slice(&chunk[..n.min(space)]);
            }
        }
        buf
    });
    let err_handle = std::thread::spawn(move || {
        let (mut tail, mut chunk) = (Vec::new(), [0u8; 4096]);
        while let Ok(n) = stderr_pipe.read(&mut chunk) {
            if n == 0 {
                break;
            }
            tail.extend_from_slice(&chunk[..n]);
            if tail.len() > STDERR_TAIL_BYTES * 2 {
                tail.drain(..tail.len() - STDERR_TAIL_BYTES);
            }
        }
        if tail.len() > STDERR_TAIL_BYTES {
            tail.drain(..tail.len() - STDERR_TAIL_BYTES);
        }
        String::from_utf8_lossy(&tail).trim().to_owned()
    });

    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(s)) => break Some(s),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(POLL_INTERVAL),
            Ok(None) => {
                terminate_process_group(&mut child, pid);
                let _ = (out_handle.join(), err_handle.join());
                return Err(MediaError::failed(
                    "timeout",
                    "Media subprocess exceeded its time limit.",
                ));
            }
            Err(_) => {
                terminate_process_group(&mut child, pid);
                break None;
            }
        }
    };
    Ok(CommandOutput {
        status: status.and_then(|s| s.code()).unwrap_or(1),
        stdout: out_handle.join().unwrap_or_default(),
        stderr: err_handle.join().unwrap_or_default(),
    })
}
