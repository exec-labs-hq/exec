//! Bounded child-process reaping and process-group teardown for `VoiceInputBridge`.

use std::process::Child;
use std::time::{Duration, Instant};

pub(super) fn wait_or_kill_child(mut child: Child, grace: Duration) {
    let deadline = Instant::now() + grace;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(50)),
            Ok(None) | Err(_) => {
                kill_process_tree(&mut child);
                break;
            }
        }
    }
}

pub(super) fn kill_process_tree(child: &mut Child) {
    #[cfg(unix)]
    unsafe {
        libc::kill(-(child.id() as i32), libc::SIGKILL);
    }
    let _ = child.kill();
    let _ = child.wait();
}
