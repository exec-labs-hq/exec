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

    /// Whether macOS reports an idle-sleep hold owned by this child, read from the real power manager.
    fn os_holds(pid: u32) -> bool {
        let out = Command::new("/usr/bin/pmset")
            .args(["-g", "assertions"])
            .output()
            .expect("pmset runs");
        String::from_utf8_lossy(&out.stdout).lines().any(|line| {
            line.contains(&format!("pid {pid}(caffeinate)"))
                && line.contains("PreventUserIdleSystemSleep")
        })
    }

    fn child_pid(awake: &KeepAwake) -> u32 {
        awake
            .0
            .lock()
            .unwrap()
            .as_ref()
            .expect("a child is held")
            .id()
    }

    fn wait_for(mut condition: impl FnMut() -> bool) -> bool {
        for _ in 0..40 {
            if condition() {
                return true;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        false
    }

    #[test]
    fn the_os_really_holds_the_mac_awake_while_on_and_releases_it_when_off() {
        let awake = KeepAwake::default();
        assert!(awake.set(true));
        let pid = child_pid(&awake);
        assert!(
            wait_for(|| os_holds(pid)),
            "macOS shows no idle-sleep hold for caffeinate"
        );
        awake.set(false);
        assert!(
            wait_for(|| !os_holds(pid)),
            "the hold outlived turning it off"
        );
    }

    #[test]
    fn a_hold_that_macos_or_a_crash_ended_is_started_again_on_the_next_assert() {
        let awake = KeepAwake::default();
        assert!(awake.set(true));
        let first = child_pid(&awake);
        let _ = awake.0.lock().unwrap().as_mut().unwrap().kill();
        assert!(wait_for(|| !os_holds(first)));
        assert!(
            awake.set(true),
            "the periodic re-assert must recover the hold"
        );
        let second = child_pid(&awake);
        assert_ne!(first, second);
        assert!(wait_for(|| os_holds(second)));
        awake.set(false);
    }

    #[test]
    fn dropping_exec_without_releasing_still_ends_the_hold() {
        // `-w <pid>` ties the hold to a watched pid; a stand-in short-lived process proves it ends with it.
        let mut watched = Command::new("/bin/sleep").arg("30").spawn().unwrap();
        let mut hold = Command::new("/usr/bin/caffeinate")
            .args(["-i", "-s", "-w", &watched.id().to_string()])
            .spawn()
            .unwrap();
        assert!(wait_for(|| os_holds(hold.id())));
        watched.kill().unwrap();
        watched.wait().unwrap();
        assert!(
            wait_for(|| hold.try_wait().unwrap().is_some()),
            "caffeinate outlived the app"
        );
    }
}
