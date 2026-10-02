use std::time::Duration;

#[cfg(windows)]
use std::process::Stdio;

use tokio::process::{Child, Command};
use tokio::time::{self, Instant};

use crate::reliability::ServiceError;

use super::EXIT_POLL_INTERVAL;

pub(super) struct TerminationResult {
    pub(super) exit_code: Option<i32>,
    pub(super) error: Option<ServiceError>,
}

#[cfg(unix)]
pub(super) async fn terminate_process_tree(
    child: &mut Child,
    grace: Duration,
) -> TerminationResult {
    let Some(process_id) = child.id() else {
        return already_exited_result(child);
    };

    terminate_group(process_id, false);
    let grace_deadline = Instant::now() + grace;
    // The leader exiting is not enough: a descendant may ignore SIGTERM and keep
    // running. The group is done only when it has no members left.
    let mut leader_exit = None;
    loop {
        if leader_exit.is_none() {
            match child.try_wait() {
                Ok(Some(status)) => leader_exit = Some(status.code()),
                Ok(None) => {}
                Err(_) => return unsafe_termination_result(),
            }
        }
        if let Some(exit_code) = leader_exit {
            if !group_is_alive(process_id) {
                return TerminationResult {
                    exit_code,
                    error: None,
                };
            }
        }
        if Instant::now() >= grace_deadline {
            break;
        }
        time::sleep(EXIT_POLL_INTERVAL).await;
    }

    terminate_group(process_id, true);
    match leader_exit {
        Some(exit_code) => reap_group(process_id, exit_code).await,
        None => reap_with_timeout(child).await,
    }
}

/// Wait briefly for a SIGKILLed group, whose leader is already reaped, to empty.
#[cfg(unix)]
async fn reap_group(process_id: u32, exit_code: Option<i32>) -> TerminationResult {
    let deadline = Instant::now() + Duration::from_secs(2);
    while group_is_alive(process_id) {
        if Instant::now() >= deadline {
            return unsafe_termination_result();
        }
        time::sleep(EXIT_POLL_INTERVAL).await;
    }
    TerminationResult {
        exit_code,
        error: None,
    }
}

#[cfg(windows)]
pub(super) async fn terminate_process_tree(
    child: &mut Child,
    _grace: Duration,
) -> TerminationResult {
    let Some(process_id) = child.id() else {
        return already_exited_result(child);
    };
    if tokio::task::spawn_blocking(move || terminate_group(process_id, true))
        .await
        .is_err()
    {
        let _ = child.start_kill();
    }
    reap_with_timeout(child).await
}

#[cfg(not(any(unix, windows)))]
pub(super) async fn terminate_process_tree(
    child: &mut Child,
    _grace: Duration,
) -> TerminationResult {
    if child.start_kill().is_err() {
        return unsafe_termination_result();
    }
    reap_with_timeout(child).await
}

fn already_exited_result(child: &mut Child) -> TerminationResult {
    TerminationResult {
        exit_code: child
            .try_wait()
            .ok()
            .flatten()
            .and_then(|status| status.code()),
        error: None,
    }
}

fn unsafe_termination_result() -> TerminationResult {
    TerminationResult {
        exit_code: None,
        error: Some(ServiceError::new(
            "process_failed",
            "The process could not be stopped safely.",
            false,
        )),
    }
}

async fn reap_with_timeout(child: &mut Child) -> TerminationResult {
    match time::timeout(Duration::from_secs(2), child.wait()).await {
        Ok(Ok(status)) => TerminationResult {
            exit_code: status.code(),
            error: None,
        },
        _ => unsafe_termination_result(),
    }
}

#[cfg(unix)]
pub(super) fn configure_process_group(command: &mut Command) {
    use std::os::unix::process::CommandExt;
    command.as_std_mut().process_group(0);
}

#[cfg(not(unix))]
pub(super) fn configure_process_group(_command: &mut Command) {}

/// Signal the isolated process group led by `process_id`.
#[cfg(unix)]
pub(super) fn terminate_group(process_id: u32, force: bool) {
    let signal = if force { libc::SIGKILL } else { libc::SIGTERM };
    // Negative PID addresses the isolated process group created at spawn.
    unsafe {
        libc::kill(-(process_id as i32), signal);
    }
}

#[cfg(windows)]
pub(super) fn terminate_group(process_id: u32, _force: bool) {
    let _ = std::process::Command::new("taskkill")
        .args(["/PID", &process_id.to_string(), "/T", "/F"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

#[cfg(not(any(unix, windows)))]
pub(super) fn terminate_group(_process_id: u32, _force: bool) {}

#[cfg(unix)]
pub(super) fn group_is_alive(process_id: u32) -> bool {
    // Signal 0 performs permission/existence checking without delivery.
    unsafe { libc::kill(-(process_id as i32), 0) == 0 }
}

#[cfg(not(unix))]
pub(super) fn group_is_alive(_process_id: u32) -> bool {
    false
}
