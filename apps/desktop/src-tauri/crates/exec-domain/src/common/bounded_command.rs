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
//!   timeout can stop grandchildren too. Pipe drainage remains bounded even
//!   when a descendant holds an inherited stream after the direct child exits.
//!
//! This is deliberately blocking. Every caller already runs on a blocking
//! worker (`spawn_blocking`) or during startup, never on the UI main thread and
//! never inside an OS-owned callback.

use std::io;
use std::process::{Child, Command, ExitStatus, Stdio};
use std::time::{Duration, Instant};

use super::command_pipe::CappedPipe;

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
/// group, the deadline, nonblocking drainage, and the caps, so callers cannot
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
    let deadline = Instant::now() + timeout;
    let result = (|| {
        let mut stdout = CappedPipe::new(child.stdout.take().expect("piped stdout"), max_bytes)?;
        let mut stderr = CappedPipe::new(child.stderr.take().expect("piped stderr"), max_bytes)?;
        let mut status = None;
        let timed_out = loop {
            if Instant::now() >= deadline {
                status = stop_process_group(&mut child).or(status);
                break true;
            }
            stdout.drain()?;
            stderr.drain()?;
            if status.is_none() {
                status = child.try_wait()?;
            }
            if status.is_some() && stdout.is_finished() && stderr.is_finished() {
                break false;
            }
            std::thread::sleep(
                POLL_INTERVAL.min(deadline.saturating_duration_since(Instant::now())),
            );
        };
        let (stdout, stdout_truncated) = stdout.into_output();
        let (stderr, stderr_truncated) = stderr.into_output();
        Ok(BoundedOutput {
            exit_code: status.and_then(|status| status.code()),
            timed_out,
            stdout,
            stderr,
            truncated: stdout_truncated || stderr_truncated,
        })
    })();
    if result.is_err() {
        stop_process_group(&mut child);
    }
    result
}

/// Stop only this child's group, even after its leader exits. The child must
/// have been spawned with `isolate_process_group`; descendants can still own
/// pipes and mutate files after the leader exits. No caller-supplied PID is used.
pub fn stop_process_group(child: &mut Child) -> Option<ExitStatus> {
    let process_id = child.id();
    let mut status = child.try_wait().ok().flatten();
    terminate_group(process_id, false);
    let grace = Instant::now() + GRACE_AFTER_TERM;
    while group_is_alive(process_id) && Instant::now() < grace {
        if status.is_none() {
            status = child.try_wait().ok().flatten();
        }
        std::thread::sleep(POLL_INTERVAL);
    }
    if group_is_alive(process_id) {
        terminate_group(process_id, true);
    }
    if status.is_none() {
        status = reap_until(child, Instant::now() + GRACE_AFTER_TERM);
    }
    status
}

#[cfg(unix)]
fn group_is_alive(process_id: u32) -> bool {
    // Signal zero only checks the invocation's captured group; no PID discovery.
    unsafe { libc::kill(-(process_id as i32), 0) == 0 }
}

#[cfg(not(unix))]
fn group_is_alive(_process_id: u32) -> bool {
    false
}

fn reap_until(child: &mut Child, deadline: Instant) -> Option<ExitStatus> {
    while Instant::now() < deadline {
        match child.try_wait() {
            Ok(Some(status)) => return Some(status),
            Err(_) => return None,
            Ok(None) => std::thread::sleep(POLL_INTERVAL),
        }
    }
    None
}

/// Give the child its own process group so a timeout can reach grandchildren.
///
/// This mirrors `operation::process::configure_process_group`. The two cannot
/// be merged without pulling the async operation runtime into startup code, and
/// the primitive is three lines, so they are kept parallel and cross-referenced
/// rather than shared.
#[cfg(unix)]
pub fn isolate_process_group(command: &mut Command) {
    use std::os::unix::process::CommandExt;
    command.process_group(0);
}

#[cfg(not(unix))]
pub fn isolate_process_group(_command: &mut Command) {}

/// Signal the isolated group led by `process_id`.
#[cfg(unix)]
fn terminate_group(process_id: u32, force: bool) {
    let signal = if force { libc::SIGKILL } else { libc::SIGTERM };
    // A negative PID addresses only the group this invocation created at spawn.
    unsafe {
        libc::kill(-(process_id as i32), signal);
    }
}

#[cfg(windows)]
fn terminate_group(process_id: u32, _force: bool) {
    let helper = Command::new("taskkill")
        .args(["/PID", &process_id.to_string(), "/T", "/F"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn();
    if let Ok(mut helper) = helper {
        if reap_until(&mut helper, Instant::now() + GRACE_AFTER_TERM).is_none() {
            let _ = helper.kill();
            let _ = reap_until(&mut helper, Instant::now() + GRACE_AFTER_TERM);
        }
    }
}

#[cfg(not(any(unix, windows)))]
fn terminate_group(_process_id: u32, _force: bool) {}

#[cfg(all(test, unix))]
#[path = "bounded_command_tests.rs"]
mod tests;
