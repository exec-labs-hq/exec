//! Observe exact child exit without releasing its numeric PID ownership.
use std::io;
use std::process::Child;

/// Never reaps or signals. A successful observation keeps the child waitable.
pub(super) fn observe_exit(child: &Child) -> io::Result<bool> {
    #[cfg(unix)]
    {
        let pid = libc::pid_t::try_from(child.id())
            .map_err(|_| io::Error::from(io::ErrorKind::InvalidInput))?;
        // siginfo_t contains only zero-valid scalar/pointer fields. Initializing
        // it also gives WNOHANG's no-status result an explicit empty marker.
        let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
        let result = unsafe {
            libc::waitid(
                libc::P_PID,
                pid as libc::id_t,
                &mut info,
                libc::WEXITED | libc::WNOHANG | libc::WNOWAIT,
            )
        };
        if result != 0 {
            return Err(io::Error::last_os_error());
        }
        let reported = unsafe { info.si_pid() };
        if reported == 0 {
            return Ok(false);
        }
        if reported == pid
            && info.si_signo == libc::SIGCHLD
            && matches!(
                info.si_code,
                libc::CLD_EXITED | libc::CLD_KILLED | libc::CLD_DUMPED
            )
        {
            return Ok(true);
        }
        Err(io::Error::from(io::ErrorKind::InvalidData))
    }
    #[cfg(not(unix))]
    {
        let _ = child;
        Err(io::Error::from(io::ErrorKind::Unsupported))
    }
}

#[cfg(test)]
pub(super) type ExitObserver = std::sync::Arc<dyn Fn(ExitPoint, &Child, bool) + Send + Sync>;

#[cfg(test)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum ExitPoint {
    BeforeGroupSignal,
    BeforeReap,
    AfterReap,
    BeforeGroupObservation,
}
