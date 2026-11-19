//! Cancellation token and bounded process-group termination (SIGTERM then SIGKILL).

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use exec_domain::operation::process::TrackedChildGroup;
use tokio::sync::Notify;

pub const DEFAULT_CANCEL_GRACE: Duration = Duration::from_secs(2);
const POLL_INTERVAL: Duration = Duration::from_millis(10);
const REAP_WAIT_CAP: Duration = Duration::from_secs(2);

#[derive(Default)]
struct CancelInner {
    cancelled: AtomicBool,
    notify: Notify,
}

#[derive(Clone, Default)]
pub struct CancelToken {
    inner: Arc<CancelInner>,
}

impl CancelToken {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn cancel(&self) {
        self.inner.cancelled.store(true, Ordering::Release);
        self.inner.notify.notify_waiters();
    }

    pub fn is_cancelled(&self) -> bool {
        self.inner.cancelled.load(Ordering::Acquire)
    }

    pub async fn cancelled(&self) {
        let notified = self.inner.notify.notified();
        tokio::pin!(notified);
        notified.as_mut().enable();
        if !self.is_cancelled() {
            notified.await;
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TerminationOutcome {
    pub exit_code: Option<i32>,
    pub escalated_to_sigkill: bool,
}

#[cfg(unix)]
pub fn send_signal_to_group(pgid: u32, force: bool) -> bool {
    let Ok(pgid_i32) = libc::pid_t::try_from(pgid) else {
        return false;
    };
    if pgid_i32 <= 0 {
        return false;
    }
    let signal = if force { libc::SIGKILL } else { libc::SIGTERM };
    let result = unsafe { libc::kill(-pgid_i32, signal) };
    result == 0 || std::io::Error::last_os_error().raw_os_error() == Some(libc::ESRCH)
}

#[cfg(not(unix))]
pub fn send_signal_to_group(_pgid: u32, _force: bool) -> bool {
    false
}

#[cfg(unix)]
pub fn group_is_alive(pgid: u32) -> bool {
    let Ok(pgid_i32) = libc::pid_t::try_from(pgid) else {
        return false;
    };
    if pgid_i32 <= 0 {
        return false;
    }
    let result = unsafe { libc::kill(-pgid_i32, 0) };
    result == 0 || std::io::Error::last_os_error().raw_os_error() != Some(libc::ESRCH)
}

#[cfg(not(unix))]
pub fn group_is_alive(_pgid: u32) -> bool {
    false
}

#[cfg(unix)]
pub fn pid_is_alive(pid: u32) -> bool {
    let Ok(pid_i32) = libc::pid_t::try_from(pid) else {
        return false;
    };
    if pid_i32 <= 0 {
        return false;
    }
    let result = unsafe { libc::kill(pid_i32, 0) };
    result == 0 || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
}

#[cfg(not(unix))]
pub fn pid_is_alive(_pid: u32) -> bool {
    false
}

#[cfg(unix)]
pub(crate) fn observe_leader_exited(pid: u32) -> bool {
    let Ok(pid_i32) = libc::pid_t::try_from(pid) else {
        return false;
    };
    if pid_i32 <= 0 {
        return false;
    }
    let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
    let result = unsafe {
        libc::waitid(
            libc::P_PID,
            pid_i32 as libc::id_t,
            &mut info,
            libc::WEXITED | libc::WNOHANG | libc::WNOWAIT,
        )
    };
    if result != 0 {
        return false;
    }
    let reported = unsafe { info.si_pid() };
    reported == pid_i32
        && info.si_signo == libc::SIGCHLD
        && matches!(
            info.si_code,
            libc::CLD_EXITED | libc::CLD_KILLED | libc::CLD_DUMPED
        )
}

#[cfg(not(unix))]
pub(crate) fn observe_leader_exited(_pid: u32) -> bool {
    false
}

pub async fn terminate_child_group(
    child: &mut tokio::process::Child,
    pid: u32,
    grace: Duration,
    guard: &mut Option<TrackedChildGroup>,
) -> TerminationOutcome {
    send_signal_to_group(pid, false);
    let grace_deadline = Instant::now() + grace;
    let mut leader_exit: Option<Option<i32>> = None;

    loop {
        if leader_exit.is_none() && observe_leader_exited(pid) {
            // Untrack right before reaping while the numeric PID is still pinned.
            guard.take();
            if let Ok(Some(status)) = child.try_wait() {
                leader_exit = Some(status.code());
            }
        }
        if let Some(exit_code) = leader_exit {
            if !group_is_alive(pid) {
                return TerminationOutcome {
                    exit_code,
                    escalated_to_sigkill: false,
                };
            }
        }
        if Instant::now() >= grace_deadline {
            break;
        }
        tokio::time::sleep(POLL_INTERVAL).await;
    }

    send_signal_to_group(pid, true);
    if leader_exit.is_none() {
        let _ = child.start_kill();
        guard.take();
        if let Ok(Ok(status)) = tokio::time::timeout(REAP_WAIT_CAP, child.wait()).await {
            leader_exit = Some(status.code());
        }
    } else {
        guard.take();
    }

    let group_deadline = Instant::now() + REAP_WAIT_CAP;
    while group_is_alive(pid) && Instant::now() < group_deadline {
        tokio::time::sleep(POLL_INTERVAL).await;
    }

    TerminationOutcome {
        exit_code: leader_exit.flatten(),
        escalated_to_sigkill: true,
    }
}

/// Reap a naturally exited child while keeping PID pinning strict:
/// sweep any surviving process-group members, untrack, reap, then wait for group empty.
pub async fn reap_exited_group(
    child: &mut tokio::process::Child,
    pid: u32,
    guard: &mut Option<TrackedChildGroup>,
) -> Option<i32> {
    // While the leader is an unreaped zombie, `pid` is pinned and cannot be recycled.
    send_signal_to_group(pid, true);
    guard.take();
    let exit_code = match child.try_wait() {
        Ok(Some(status)) => status.code(),
        _ => tokio::time::timeout(REAP_WAIT_CAP, child.wait())
            .await
            .ok()
            .and_then(Result::ok)
            .and_then(|status| status.code()),
    };
    let deadline = Instant::now() + REAP_WAIT_CAP;
    while group_is_alive(pid) && Instant::now() < deadline {
        tokio::time::sleep(POLL_INTERVAL).await;
    }
    exit_code
}

pub async fn wait_for_leader_exit(child: &mut tokio::process::Child, pid: u32) {
    #[cfg(unix)]
    {
        let _ = child;
        while !observe_leader_exited(pid) {
            tokio::time::sleep(POLL_INTERVAL).await;
        }
    }
    #[cfg(not(unix))]
    {
        let _ = pid;
        let _ = child.wait().await;
    }
}
