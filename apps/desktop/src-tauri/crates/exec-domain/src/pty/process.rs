//! Bounded PTY process-tree termination.

use super::*;

/// Signal the process group led by `process_id`.
#[cfg(unix)]
fn signal_group(process_id: u32, force: bool) {
    let signal = if force { libc::SIGKILL } else { libc::SIGTERM };
    // A negative pid addresses the group, not just the leader.
    unsafe {
        libc::kill(-(process_id as i32), signal);
    }
}

#[cfg(windows)]
fn signal_group(process_id: u32, _force: bool) {
    let _ = std::process::Command::new("taskkill")
        .args(["/PID", &process_id.to_string(), "/T", "/F"])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status();
}

#[cfg(not(any(unix, windows)))]
fn signal_group(_process_id: u32, _force: bool) {}

/// Terminate one PTY and prove it is gone, or say so.
///
/// The direct child is a session leader on Unix, so the group signal covers its
/// descendants. Every wait is bounded and a direct-child kill remains a
/// fallback for platforms where that assumption does not hold.
pub(crate) fn terminate_pty(instance: &mut PtyInstance) -> Result<(), ServiceError> {
    if matches!(instance.child.try_wait(), Ok(Some(_))) {
        return Ok(());
    }

    let process_id = instance.child.process_id();
    if let Some(process_id) = process_id {
        signal_group(process_id, false);
        if reap_within(instance, TERMINATION_GRACE) {
            return Ok(());
        }
    }

    let killed = instance.child.kill().is_ok();
    if killed && reap_within(instance, TERMINATION_WAIT_BOUND) {
        return Ok(());
    }

    if let Some(process_id) = process_id {
        signal_group(process_id, true);
        if reap_within(instance, TERMINATION_WAIT_BOUND) {
            return Ok(());
        }
    }

    Err(pty_error(
        "terminal_still_running",
        "An active terminal could not be stopped. Try again.",
        true,
    ))
}

fn reap_within(instance: &mut PtyInstance, bound: Duration) -> bool {
    let deadline = Instant::now() + bound;
    loop {
        match instance.child.try_wait() {
            Ok(Some(_)) => return true,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(TERMINATION_POLL),
            Ok(None) => return false,
            Err(_) => return false,
        }
    }
}
