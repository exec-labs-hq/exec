//! Explicit filesystem roots and isolation policy for one daemon lifetime.
use std::path::{Path, PathBuf};

/// Immutable filesystem roots for one daemon lifetime.
///
/// The desktop supervisor obtains these from Tauri's path resolver before it
/// starts execd. They are not inferred inside the daemon, which keeps daemon
/// ownership independent of a GUI runtime and makes tests deterministic.
#[derive(Clone, Debug)]
pub struct DaemonBootConfig {
    pub data_root: PathBuf,
    pub home_root: PathBuf,
    pub isolated_qa: bool,
    pub headless_runner: bool,
}

impl DaemonBootConfig {
    pub fn new(data_root: PathBuf, home_root: PathBuf) -> Self {
        Self {
            data_root,
            home_root,
            isolated_qa: false,
            headless_runner: false,
        }
    }

    /// Compatibility constructor for M6 tests. Production always calls
    /// `boot_with_config` with a real home root.
    pub fn temporary(data_root: &Path) -> Self {
        Self::new(data_root.to_path_buf(), data_root.join("home"))
    }
}
