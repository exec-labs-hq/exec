use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use super::AppLauncher;
use crate::endpoint;
use crate::mode::RelayMode;

pub(super) struct PackagedApp {
    bundle: PathBuf,
    daemon: PathBuf,
    data_root: PathBuf,
}

impl PackagedApp {
    pub(super) fn new(socket: &Path, executable: &Path) -> Option<Self> {
        // The app only starts its own daemon and cannot serve an overridden socket.
        if socket != endpoint::installed_socket_path()? {
            return None;
        }
        let bundle = app_bundle(executable)?;
        let daemon = bundle.join("Contents/MacOS/execd");
        Some(Self {
            bundle,
            daemon,
            data_root: socket.parent()?.to_owned(),
        })
    }
}

pub(super) fn app_bundle(executable: &Path) -> Option<PathBuf> {
    let executable = executable.canonicalize().ok()?;
    let bundle = executable.ancestors().nth(3)?;
    (bundle.file_name()? == "Exec.app"
        && executable == bundle.join("Contents/MacOS/exec-mcp")
        && executable.is_file())
    .then(|| bundle.to_owned())
}

impl AppLauncher for PackagedApp {
    fn authorize_cold_start(&mut self, mode: &RelayMode, deadline: Instant) -> bool {
        let RelayMode::External(external) = mode else {
            return false;
        };
        if self.daemon.canonicalize().ok().as_deref() != Some(&self.daemon) {
            return false;
        }
        let Ok(credential) = external.credential() else {
            return false;
        };
        if Instant::now() >= deadline {
            return false;
        }
        let args = &external.args;
        let mut command = Command::new(&self.daemon);
        command
            .arg("verify-mcp-launch")
            .arg(&self.data_root)
            .arg(&args.connection_id)
            .arg(&args.workspace_path)
            .arg(args.toolsets.join(","))
            .arg(if args.read_only { "1" } else { "0" })
            .stdin(Stdio::piped());
        let Some(mut child) = spawn(&mut command) else {
            return false;
        };
        // The secret is at most 256 bytes, below the minimum pipe capacity.
        let sent = child
            .stdin
            .take()
            .is_some_and(|mut input| input.write_all(credential.as_bytes()).is_ok());
        if !sent {
            terminate(child);
            return false;
        }
        wait(child, deadline)
    }

    fn launch(&mut self, deadline: Instant) -> bool {
        if Instant::now() >= deadline {
            return false;
        }
        let mut command = Command::new("/usr/bin/open");
        command
            .arg("-g")
            .arg("-a")
            .arg(&self.bundle)
            .stdin(Stdio::null());
        spawn(&mut command).is_some_and(|child| wait(child, deadline))
    }
}

fn spawn(command: &mut Command) -> Option<Child> {
    command
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .ok()
}

fn wait(mut child: Child, deadline: Instant) -> bool {
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return status.success(),
            Ok(None) if Instant::now() < deadline => {
                std::thread::sleep(
                    Duration::from_millis(25)
                        .min(deadline.saturating_duration_since(Instant::now())),
                );
            }
            _ => {
                terminate(child);
                return false;
            }
        }
    }
}

fn terminate(mut child: Child) {
    let _ = child.kill();
    let _ = child.wait();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn launch_regression_expired_launcher_child_is_killed_and_reaped() {
        let child = Command::new("/bin/sleep")
            .arg("30")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let pid = child.id() as libc::pid_t;
        assert!(!wait(child, Instant::now()));
        // SAFETY: waitpid observes whether the spawned child is already reaped.
        assert_eq!(
            unsafe { libc::waitpid(pid, std::ptr::null_mut(), libc::WNOHANG) },
            -1
        );
        assert_eq!(
            std::io::Error::last_os_error().raw_os_error(),
            Some(libc::ECHILD)
        );
    }
}
