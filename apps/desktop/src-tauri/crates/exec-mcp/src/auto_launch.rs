//! Start the packaged Exec app for an approved external Canvas or video connection.

use std::path::Path;
use std::time::{Duration, Instant};

use crate::mode::RelayMode;

#[cfg(any(target_os = "macos", test))]
const WAIT: Duration = Duration::from_secs(20);
#[cfg(any(target_os = "macos", test))]
const POLL: Duration = Duration::from_millis(250);
#[cfg(any(target_os = "macos", test))]
const COOLDOWN: Duration = Duration::from_secs(60);
const APP_TOOLSETS: [&str; 2] = ["canvas", "video"];

#[cfg(target_os = "macos")]
mod macos;

pub(crate) trait AppLauncher: Send {
    fn authorize_cold_start(&mut self, mode: &RelayMode, deadline: Instant) -> bool;
    fn launch(&mut self, deadline: Instant) -> bool;
}

pub(crate) struct AutoLaunch {
    launcher: Box<dyn AppLauncher>,
    pub(crate) wait: Duration,
    pub(crate) poll: Duration,
    pub(crate) cooldown: Duration,
    last_launch: Option<Instant>,
    give_up_until: Option<Instant>,
}

impl AutoLaunch {
    #[cfg(any(target_os = "macos", test))]
    pub(crate) fn new(launcher: Box<dyn AppLauncher>) -> Self {
        Self {
            launcher,
            wait: WAIT,
            poll: POLL,
            cooldown: COOLDOWN,
            last_launch: None,
            give_up_until: None,
        }
    }

    pub(crate) fn for_mode(
        mode: &RelayMode,
        socket: Option<&Path>,
        executable: Option<&Path>,
    ) -> Option<Self> {
        if let RelayMode::External(external) = mode {
            if external
                .args
                .toolsets
                .iter()
                .any(|set| APP_TOOLSETS.contains(&set.as_str()))
            {
                return platform_launcher(socket?, executable?);
            }
        }
        None
    }

    pub(crate) fn serves(tool: &str) -> bool {
        tool.starts_with("canvas_") || tool.starts_with("video_")
    }

    pub(crate) fn backing_off(&self) -> bool {
        self.give_up_until
            .is_some_and(|until| Instant::now() < until)
    }

    pub(crate) fn gave_up(&mut self) {
        self.give_up_until = Some(Instant::now() + self.cooldown);
    }

    pub(crate) fn launch_due(&self) -> bool {
        !self.backing_off()
            && self
                .last_launch
                .is_none_or(|at| at.elapsed() >= self.cooldown)
    }

    pub(crate) fn authorize_cold_start(&mut self, mode: &RelayMode, deadline: Instant) -> bool {
        self.launcher.authorize_cold_start(mode, deadline)
    }

    pub(crate) fn launch(&mut self, deadline: Instant) -> bool {
        if Instant::now() >= deadline {
            return false;
        }
        self.last_launch = Some(Instant::now());
        if self.launcher.launch(deadline) {
            return true;
        }
        // The stdio relay has no logging sink. A fixed failure line bypasses
        // stdout, which is exclusively reserved for MCP frames.
        use std::io::Write;
        let _ = std::io::stderr().write_all(b"exec-mcp: could not start Exec\n");
        false
    }
}

#[cfg(target_os = "macos")]
fn platform_launcher(socket: &Path, executable: &Path) -> Option<AutoLaunch> {
    macos::PackagedApp::new(socket, executable).map(|app| AutoLaunch::new(Box::new(app)))
}

#[cfg(not(target_os = "macos"))]
fn platform_launcher(_: &Path, _: &Path) -> Option<AutoLaunch> {
    None
}

#[cfg(test)]
#[path = "auto_launch_tests.rs"]
mod tests;
