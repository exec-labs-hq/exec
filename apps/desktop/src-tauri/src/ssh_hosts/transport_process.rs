//! Bound native SSH startup and transfer subprocess ownership to the live client.

use std::io::BufReader;
use std::process::{ChildStdin, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use exec_daemon::client::{ConnectionOptions, DaemonClient};
use exec_domain::reliability::ServiceError;

use super::transport::ssh_failed;

const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(12);

pub(super) struct SshGreetingProcess {
    stdin: ChildStdin,
    handle: Arc<SshChildGuard>,
    done: Arc<AtomicBool>,
}

impl SshGreetingProcess {
    pub(super) fn spawn(args: &[String]) -> Result<(Self, BufReader<ChildStdout>), ServiceError> {
        let child = Command::new("/usr/bin/ssh")
            .args(args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| ssh_failed())?;
        let handle = Arc::new(SshChildGuard(Mutex::new(Some(child))));
        let (stdin, stdout) = {
            let mut slot = handle.0.lock().map_err(|_| ssh_failed())?;
            let child = slot.as_mut().ok_or_else(ssh_failed)?;
            let stdin = child.stdin.take().ok_or_else(ssh_failed)?;
            let stdout = child.stdout.take().ok_or_else(ssh_failed)?;
            (stdin, stdout)
        };
        let done = Arc::new(AtomicBool::new(false));
        spawn_handshake_watchdog(handle.clone(), done.clone());
        Ok((
            Self {
                stdin,
                handle,
                done,
            },
            BufReader::new(stdout),
        ))
    }

    pub(super) fn terminate(self) {
        self.done.store(true, Ordering::Release);
        self.handle.terminate();
    }

    pub(super) fn authenticate(
        self,
        reader: BufReader<ChildStdout>,
        token: &str,
        options: ConnectionOptions,
    ) -> Result<DaemonClient, ServiceError> {
        let close_handle = self.handle.clone();
        let result = DaemonClient::connect_streams_with_teardown(
            reader,
            self.stdin,
            token,
            options,
            move || close_handle.terminate(),
        );
        self.done.store(true, Ordering::Release);
        result.map_err(|_| {
            self.handle.terminate();
            ssh_failed()
        })
    }
}

fn spawn_handshake_watchdog(handle: Arc<SshChildGuard>, done: Arc<AtomicBool>) {
    std::thread::spawn(move || {
        let deadline = Instant::now() + HANDSHAKE_TIMEOUT;
        while Instant::now() < deadline {
            if done.load(Ordering::Acquire) {
                return;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        if !done.load(Ordering::Acquire) {
            handle.terminate();
        }
    });
}

struct SshChildGuard(Mutex<Option<std::process::Child>>);

impl SshChildGuard {
    fn terminate(&self) {
        let Some(mut child) = self.0.lock().ok().and_then(|mut slot| slot.take()) else {
            return;
        };
        #[cfg(unix)]
        unsafe {
            let _ = libc::kill(child.id() as libc::pid_t, libc::SIGTERM);
        }
        let deadline = Instant::now() + Duration::from_millis(150);
        while Instant::now() < deadline {
            if child.try_wait().ok().flatten().is_some() {
                return;
            }
            std::thread::sleep(Duration::from_millis(15));
        }
        let _ = child.kill();
        let reap = Instant::now() + Duration::from_millis(150);
        while Instant::now() < reap && child.try_wait().ok().flatten().is_none() {
            std::thread::sleep(Duration::from_millis(10));
        }
    }
}

impl Drop for SshChildGuard {
    fn drop(&mut self) {
        self.terminate();
    }
}
