use std::path::Path;
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use super::NativeNotificationError;

pub(super) fn launch(app: &Path) -> Result<(), NativeNotificationError> {
    let mut child = Command::new("/usr/bin/open")
        .args(["-g", "-a"])
        .arg(app)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| NativeNotificationError::Unavailable)?;
    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        if let Ok(Some(status)) = child.try_wait() {
            return if status.success() {
                Ok(())
            } else {
                Err(NativeNotificationError::Unavailable)
            };
        }
        if Instant::now() >= deadline {
            break;
        }
        thread::sleep(Duration::from_millis(20));
    }
    // The short-lived LaunchServices caller is owned here. The app LaunchServices
    // starts is intentionally resident and is not a Console child process.
    #[cfg(unix)]
    {
        // SAFETY: kill signals only the child PID retained by this owner.
        unsafe { libc::kill(child.id() as libc::pid_t, libc::SIGTERM) };
        let grace = Instant::now() + Duration::from_millis(100);
        while Instant::now() < grace {
            if let Ok(Some(_)) = child.try_wait() {
                return Err(NativeNotificationError::Unavailable);
            }
            thread::sleep(Duration::from_millis(10));
        }
    }
    let _ = child.kill();
    let _ = child.wait();
    Err(NativeNotificationError::Unavailable)
}
