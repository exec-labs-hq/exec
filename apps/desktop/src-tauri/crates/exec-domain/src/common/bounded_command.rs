//! Bounded synchronous execution for short-lived, non-interactive helpers.
//!
//! Two callers need the same primitive and must not grow separate versions of
//! it: the login-environment snapshot (`login_env`) and the terminal-agent
//! version probe (`terminal_agents`). Both run an untrusted-ish local program
//! that may hang, may print forever, and may fork children that outlive it.
//!
//! The guarantees this module provides:
//!
//! - **Bounded time.** A deadline is always enforced, and expiry is reported
//!   rather than hidden behind an error string.
//! - **Bounded memory.** Output beyond `max_bytes` is counted and discarded,
//!   never buffered. Draining continues so the child cannot deadlock on a full
//!   pipe while we are waiting for it to exit.
//! - **Bounded process tree.** The child leads its own process group, so a
//!   timeout kills grandchildren too. Killing only the direct child would leave
//!   a grandchild holding the pipe open and hang the reader join below.
//!
//! This is deliberately blocking. Every caller already runs on a blocking
//! worker (`spawn_blocking`) or during startup, never on the UI main thread and
//! never inside an OS-owned callback.

use std::io::{self, Read};
use std::process::{Child, Command, Stdio};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

/// How often the wait loop re-checks a child that has not exited.
///
/// Ten milliseconds is imperceptible against the multi-second deadlines these
/// callers use, and keeps a fast `--version` probe from paying a sleep penalty.
const POLL_INTERVAL: Duration = Duration::from_millis(10);

/// How long a timed-out process group gets to honour SIGTERM before SIGKILL.
const GRACE_AFTER_TERM: Duration = Duration::from_millis(250);

/// The outcome of one bounded run.
#[derive(Debug, Clone)]
pub struct BoundedOutput {
    /// `None` when the process was signalled, including our own timeout kill.
    pub exit_code: Option<i32>,
    pub timed_out: bool,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
    /// Set when either stream produced more than `max_bytes`.
    pub truncated: bool,
}

impl BoundedOutput {
    /// Exited by itself, within the deadline, with status zero.
    pub fn is_success(&self) -> bool {
        !self.timed_out && self.exit_code == Some(0)
    }

    /// Both streams as lossy UTF-8, in stdout-then-stderr order.
    ///
    /// Version banners are printed to either stream depending on the vendor, so
    /// every caller that scrapes one has to look at both.
    pub fn combined_text(&self) -> String {
        let mut text = String::from_utf8_lossy(&self.stdout).into_owned();
        if !self.stderr.is_empty() {
            if !text.is_empty() {
                text.push('\n');
            }
            text.push_str(&String::from_utf8_lossy(&self.stderr));
        }
        text
    }
}

/// Run `command` to completion under a deadline and an output cap.
///
/// `command` must already carry its program, arguments, environment, and
/// working directory. This function owns only the stdio wiring, the process
/// group, the deadline, and the caps, so that no caller can accidentally
/// inherit the parent's stdin or leave a stream unbounded.
pub fn run_bounded(
    mut command: Command,
    timeout: Duration,
    max_bytes: usize,
) -> io::Result<BoundedOutput> {
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    isolate_process_group(&mut command);

    let mut child = command.spawn()?;
    let process_id = child.id();

    // Take both pipes before waiting. Reading them on the calling thread would
    // deadlock the moment the child filled the other one.
    let stdout = child.stdout.take().map(|pipe| drain(pipe, max_bytes));
    let stderr = child.stderr.take().map(|pipe| drain(pipe, max_bytes));

    let timed_out = wait_bounded(&mut child, process_id, timeout)?;

    // Safe to join now: the child and its group are gone, so every writer on
    // these pipes is closed and both reader threads have seen EOF.
    let (stdout, stdout_truncated) = join_drain(stdout);
    let (stderr, stderr_truncated) = join_drain(stderr);

    Ok(BoundedOutput {
        exit_code: child.wait()?.code(),
        timed_out,
        stdout,
        stderr,
        truncated: stdout_truncated || stderr_truncated,
    })
}

/// Poll for exit until the deadline, then terminate the whole group.
///
/// Returns whether the deadline was reached.
fn wait_bounded(child: &mut Child, process_id: u32, timeout: Duration) -> io::Result<bool> {
    let deadline = Instant::now() + timeout;
    loop {
        if child.try_wait()?.is_some() {
            return Ok(false);
        }
        if Instant::now() >= deadline {
            break;
        }
        std::thread::sleep(POLL_INTERVAL);
    }

    terminate_group(process_id, false);
    let grace = Instant::now() + GRACE_AFTER_TERM;
    while Instant::now() < grace {
        if child.try_wait()?.is_some() {
            return Ok(true);
        }
        std::thread::sleep(POLL_INTERVAL);
    }
    terminate_group(process_id, true);
    Ok(true)
}

/// Read one pipe on its own thread, keeping at most `max_bytes`.
///
/// Reading continues past the cap and discards the excess. Stopping early would
/// leave a chatty child blocked on a full pipe, which would turn our deadline
/// into the only exit path for a program that was otherwise about to finish.
fn drain<R: Read + Send + 'static>(mut pipe: R, max_bytes: usize) -> JoinHandle<(Vec<u8>, bool)> {
    std::thread::spawn(move || {
        let mut kept = Vec::new();
        let mut truncated = false;
        let mut buffer = [0u8; 8192];
        loop {
            match pipe.read(&mut buffer) {
                Ok(0) | Err(_) => break,
                Ok(read) => {
                    let remaining = max_bytes.saturating_sub(kept.len());
                    if remaining == 0 {
                        truncated = true;
                        continue;
                    }
                    let take = remaining.min(read);
                    kept.extend_from_slice(&buffer[..take]);
                    truncated |= take < read;
                }
            }
        }
        (kept, truncated)
    })
}

fn join_drain(handle: Option<JoinHandle<(Vec<u8>, bool)>>) -> (Vec<u8>, bool) {
    handle
        .and_then(|handle| handle.join().ok())
        .unwrap_or_else(|| (Vec::new(), false))
}

/// Give the child its own process group so a timeout can reach grandchildren.
///
/// This mirrors `operation::process::configure_process_group`. The two cannot
/// be merged without pulling the async operation runtime into startup code, and
/// the primitive is three lines, so they are kept parallel and cross-referenced
/// rather than shared.
#[cfg(unix)]
fn isolate_process_group(command: &mut Command) {
    use std::os::unix::process::CommandExt;
    command.process_group(0);
}

#[cfg(not(unix))]
fn isolate_process_group(_command: &mut Command) {}

/// Signal the isolated group led by `process_id`.
#[cfg(unix)]
fn terminate_group(process_id: u32, force: bool) {
    let signal = if force { libc::SIGKILL } else { libc::SIGTERM };
    // A negative PID addresses the group created at spawn, not just the leader.
    unsafe {
        libc::kill(-(process_id as i32), signal);
    }
}

#[cfg(windows)]
fn terminate_group(process_id: u32, _force: bool) {
    let _ = Command::new("taskkill")
        .args(["/PID", &process_id.to_string(), "/T", "/F"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

#[cfg(not(any(unix, windows)))]
fn terminate_group(_process_id: u32, _force: bool) {}

#[cfg(test)]
#[path = "bounded_command_tests.rs"]
mod tests;
