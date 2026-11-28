//! Validated runtime switches for lifecycle optimizations (`EXEC_OPT_*`).
//!
//! Each switch has a shipped default (`DEFAULT_ON`). Unset or empty means that default. `0` always
//! restores the previous lifecycle and `1` always enables the optimization, with no rebuild. Any
//! other value keeps the previous lifecycle and reports one diagnostic, so a typo can never
//! half-enable a behavior. Switches never bypass auth, caller checks, paid-work retention or privacy.

use std::sync::Mutex;

/// Lazy `"auth"` window: created on demand and destroyed once the Console is visible.
pub const LAZY_AUTH: &str = "EXEC_OPT_LAZY_AUTH";
/// Evict the idle `/companion/` WebView after 90s with no call and no launcher.
pub const COMPANION_EVICT: &str = "EXEC_OPT_COMPANION_EVICT";

/// Stop the idle Studio host after 60s with no request, project, job or cleanup owner.
pub const STUDIO_IDLE: &str = "EXEC_OPT_STUDIO_IDLE";
/// Retire the idle `harness-host` after 5m with no lease of any kind.
pub const HARNESS_IDLE: &str = "EXEC_OPT_HARNESS_IDLE";
/// Dial the dictation socket on first authorized dictation instead of at session start.
pub const LAZY_DICTATION: &str = "EXEC_OPT_LAZY_DICTATION";
/// Park `exec-audiod` input capture once every capture and playback owner has drained.
pub const CAPTURE_PARK: &str = "EXEC_OPT_CAPTURE_PARK";

/// Read skill lists without bodies and fetch one body when a skill is opened or run (REV-030).
pub const SKILLS_SUMMARY: &str = "EXEC_OPT_SKILLS_SUMMARY";

/// Ask the gateway for generated images as raw bytes instead of base64 JSON (RFC-B5, REV-031).
pub const MEDIA_STREAM: &str = "EXEC_OPT_MEDIA_STREAM";

/// Host `exec-memoryd` on a thread of the daemon instead of a child process (RFC-B4, REV-020).
pub const MEMORYD_INPROC: &str = "EXEC_OPT_MEMORYD_INPROC";

/// Enable verified optional 3D motion scenes (`Scene3D` / `.motion3d`) on the video timeline.
pub const MOTION_3D: &str = "EXEC_OPT_MOTION_3D";

/// Switches qualified by live QA or, for the skills summary, by an end-to-end test of every hop
/// (gateway, desktop reads, older-gateway fallbacks, UI), so they ship on. The two audio switches stay off until an attended
/// run can prove no first-syllable loss after a microphone wake and a held-key dictation.
const DEFAULT_ON: [&str; 6] = [
    LAZY_AUTH,
    STUDIO_IDLE,
    HARNESS_IDLE,
    COMPANION_EVICT,
    SKILLS_SUMMARY,
    MOTION_3D,
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Switch {
    Off,
    On,
    Invalid,
}

/// Interpret one raw environment value. Pure, so every mode and bad value is unit tested.
pub fn parse(raw: Option<&str>, default_on: bool) -> Switch {
    match raw.map(str::trim) {
        None | Some("") if default_on => Switch::On,
        None | Some("") | Some("0") => Switch::Off,
        Some("1") => Switch::On,
        Some(_) => Switch::Invalid,
    }
}

fn read(name: &str) -> Switch {
    let default_on = DEFAULT_ON.contains(&name);
    match std::env::var(name) {
        Ok(value) => parse(Some(&value), default_on),
        Err(std::env::VarError::NotPresent) => parse(None, default_on),
        Err(std::env::VarError::NotUnicode(_)) => Switch::Invalid,
    }
}

/// Names already reported, so a hot path never repeats the diagnostic.
static REPORTED: Mutex<Vec<&'static str>> = Mutex::new(Vec::new());

/// Whether the optimization is enabled. An invalid value is reported once and counts as disabled.
pub fn enabled(name: &'static str) -> bool {
    match read(name) {
        Switch::On => true,
        Switch::Off => false,
        Switch::Invalid => {
            let mut reported = REPORTED
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if !reported.contains(&name) {
                reported.push(name);
                tracing::warn!(target: "lifecycle", switch = name, "invalid lifecycle switch value; keeping previous lifecycle");
            }
            false
        }
    }
}

#[cfg(test)]
#[path = "lifecycle_switch_tests.rs"]
mod tests;
