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
    let process_id = instance.child.process_id();
    if matches!(instance.child.try_wait(), Ok(Some(_))) && group_gone(process_id) {
        return finish_tools(instance);
    }
    if let Some(process_id) = process_id {
        signal_group(process_id, false);
        if reap_within(instance, TERMINATION_GRACE) {
            return finish_tools(instance);
        }
    }

    let killed = instance.child.kill().is_ok();
    if killed && reap_within(instance, TERMINATION_WAIT_BOUND) {
        return finish_tools(instance);
    }

    if let Some(process_id) = process_id {
        signal_group(process_id, true);
        if reap_within(instance, TERMINATION_WAIT_BOUND) {
            return finish_tools(instance);
        }
    }

    Err(pty_error(
        "terminal_still_running",
        "An active terminal could not be stopped. Try again.",
        true,
    ))
}

fn finish_tools(instance: &mut PtyInstance) -> Result<(), ServiceError> {
    instance
        ._tool_grant
        .as_mut()
        .map_or(Ok(()), |grant| grant.close_tools())
        .map_err(|_| {
            pty_error(
                "terminal_still_running",
                "The terminal's tools are still closing. Try again.",
                true,
            )
        })
}

fn reap_within(instance: &mut PtyInstance, bound: Duration) -> bool {
    let deadline = Instant::now() + bound;
    loop {
        match instance.child.try_wait() {
            Ok(Some(_)) if group_gone(instance.child.process_id()) => return true,
            Ok(Some(_)) if Instant::now() < deadline => std::thread::sleep(TERMINATION_POLL),
            Ok(Some(_)) => return false,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(TERMINATION_POLL),
            Ok(None) => return false,
            Err(_) => return false,
        }
    }
}

#[cfg(unix)]
fn group_gone(process_id: Option<u32>) -> bool {
    let Some(pid) = process_id else {
        return false;
    };
    let exists = unsafe { libc::kill(-(pid as i32), 0) };
    exists == -1 && std::io::Error::last_os_error().raw_os_error() == Some(libc::ESRCH)
}

#[cfg(not(unix))]
fn group_gone(_process_id: Option<u32>) -> bool {
    true
}
