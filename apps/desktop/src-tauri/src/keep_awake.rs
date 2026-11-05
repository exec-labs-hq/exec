//! Keeps the Mac from idle-sleeping while the person asks for it (for example during agent runs).
//!
//! The assertion is a `/usr/bin/caffeinate` child (`-i` idle sleep, `-s` system sleep on AC power) tied to Exec's own pid with `-w`, so it ends by itself if
//! Exec crashes or is force-quit. Arguments are a fixed list; no shell is involved.

use std::process::{Child, Command, Stdio};
use std::sync::Mutex;

#[derive(Default)]
pub struct KeepAwake(Mutex<Option<Child>>);

fn spawn_assertion() -> Option<Child> {
    if !cfg!(target_os = "macos") {
        return None;
    }
    Command::new("/usr/bin/caffeinate")
        .args(["-i", "-s", "-w", &std::process::id().to_string()])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .ok()
}

impl KeepAwake {
    /// Idempotent. Returns whether the computer is now being kept awake.
    pub fn set(&self, active: bool) -> bool {
        let mut slot = self
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        // Forget a child that already exited so a later `true` starts a fresh one.
        if slot
            .as_mut()
            .is_some_and(|child| child.try_wait().ok().flatten().is_some())
        {
            *slot = None;
        }
        match (active, slot.is_some()) {
            (true, false) => *slot = spawn_assertion(),
            (false, true) => {
                if let Some(mut child) = slot.take() {
                    let _ = child.kill();
                    let _ = child.wait();
                }
            }
            _ => {}
        }
        slot.is_some()
    }
}

/// `false` means this host cannot keep itself awake, so the UI hides the control.
#[tauri::command]
pub fn keep_awake_supported() -> bool {
    cfg!(target_os = "macos")
}

#[tauri::command]
pub fn set_keep_awake(state: tauri::State<'_, KeepAwake>, active: bool) -> bool {
    state.set(active)
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    #[test]
    fn turning_it_on_and_off_is_idempotent_and_releases_the_child() {
        let awake = KeepAwake::default();
        assert!(awake.set(true));
        assert!(awake.set(true));
        assert!(!awake.set(false));
        assert!(!awake.set(false));
    }
}
