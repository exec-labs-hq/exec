//! What the memory supervisor keeps running: the `exec-memoryd` child process (default), or the
//! same service on a thread of this process when `EXEC_OPT_MEMORYD_INPROC=1`.

use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::Duration;

use exec_domain::lifecycle_switch::{self, MEMORYD_INPROC};
use exec_domain::reliability::ServiceError;

use super::process_inproc::InProcess;

/// Bounded grace for the child process to exit on SIGTERM before SIGKILL.
const CHILD_STOP_GRACE: Duration = Duration::from_secs(2);
/// Bounded grace for the in-process host: covers `quiesce_gracefully(600ms, 1500ms)` (1.5s)
/// plus the 2s task drain and `RUNTIME_TEARDOWN` (2s) so `.owner.lock` and sockets release
/// before `stop()` returns.
const INPROC_STOP_GRACE: Duration = Duration::from_secs(6);

pub(super) enum Host {
    Child(Child),
    InProcess(InProcess),
}

pub(super) enum State {
    Running,
    /// Ended and reaped. The text completes "exited prematurely".
    Ended(String),
}

impl Host {
    /// Whether the host is still running. An ended child is reaped.
    pub(super) fn poll(&mut self) -> State {
        match self {
            Host::Child(child) => match child.try_wait() {
                Ok(None) => State::Running,
                Ok(Some(status)) => {
                    let _ = child.wait();
                    State::Ended(format!(" with status: {status}"))
                }
                Err(error) => State::Ended(format!(": {error}")),
            },
            Host::InProcess(service) if service.is_running() => State::Running,
            Host::InProcess(_) => State::Ended(" (the in-process service ended)".into()),
        }
    }

    /// Bounded graceful stop.
    pub(super) fn stop(self) {
        match self {
            Host::Child(mut child) => {
                // SAFETY: a plain signal to a child this supervisor spawned.
                unsafe {
                    libc::kill(child.id() as i32, libc::SIGTERM);
                }
                let steps = CHILD_STOP_GRACE.as_millis() / 100;
                for _ in 0..steps {
                    if matches!(child.try_wait(), Ok(Some(_))) {
                        return;
                    }
                    std::thread::sleep(Duration::from_millis(100));
                }
                let _ = child.kill();
                let _ = child.wait();
            }
            Host::InProcess(service) => {
                service.stop(INPROC_STOP_GRACE);
            }
        }
    }
}

/// Starts the service the way the switch says. The owner token is how the supervisor knows a
/// healthy answer comes from the service it started and not from a stale one.
pub(super) fn resolved_roots(
    data_dir: &Path,
    home_root: Option<&Path>,
) -> Option<(PathBuf, PathBuf)> {
    if let Some(home) = home_root {
        return Some((home.to_path_buf(), home.join(".exec").join("memory")));
    }
    #[cfg(test)]
    {
        Some((data_dir.join("home"), data_dir.join("notes")))
    }
    #[cfg(not(test))]
    {
        let _ = data_dir;
        None
    }
}

pub(super) fn spawn(
    binary: &Path,
    data_dir: &Path,
    home_root: Option<&Path>,
    owner_token: &str,
) -> Result<Host, ServiceError> {
    let roots = resolved_roots(data_dir, home_root);
    if lifecycle_switch::enabled(MEMORYD_INPROC) {
        let mut config = exec_memoryd::MemoryConfig::new(data_dir);
        config.owner_token = Some(owner_token.to_string());
        if let Some((home, notes)) = roots {
            config.home_dir = Some(home);
            config.notes_root = notes;
        }
        return InProcess::start(config).map(Host::InProcess);
    }
    // Discrete argument array: never execute unsanitized shell strings.
    let mut cmd = Command::new(binary);
    cmd.arg("--data-dir")
        .arg(data_dir)
        .arg("--owner-token")
        .arg(owner_token)
        .arg("--parent-lifetime-stdin")
        .stdin(Stdio::piped());
    if let Some((home, notes)) = roots {
        cmd.arg("--notes-root")
            .arg(notes)
            .arg("--home-dir")
            .arg(home);
    }
    cmd.spawn().map(Host::Child).map_err(|err| {
        ServiceError::new(
            "unavailable",
            format!("Failed to spawn exec-memoryd: {err}"),
            true,
        )
    })
}

#[cfg(test)]
mod host_root_tests {
    use super::resolved_roots;
    use std::path::Path;

    #[test]
    fn explicit_home_root_places_notes_under_dot_exec_memory() {
        let (home, notes) = resolved_roots(
            Path::new("/tmp/data/memory"),
            Some(Path::new("/home/execrunner")),
        )
        .expect("roots");
        assert_eq!(home, Path::new("/home/execrunner"));
        assert_eq!(notes, Path::new("/home/execrunner/.exec/memory"));
    }
}
