//! Terminal worker supervision turns supervised PTY output and process exits
//! into the same fenced durable facts as managed worker conversations.

mod classifier;
mod runtime;
mod supervisor;
mod types;
mod watchdog;

#[cfg(test)]
mod antigravity_prompt_tests;
#[cfg(test)]
mod fallback_summary_tests;
#[cfg(test)]
mod fixture;
#[cfg(test)]
mod persistence_tests;
#[cfg(test)]
mod tests;

#[allow(unused_imports)]
pub use classifier::{
    classify, classify_prompt, exit_summary, extract_fallback_summary, settlement_from_exit,
};
#[allow(unused_imports)]
pub use supervisor::{Supervisor, TerminalWatchdogOutcome};
#[allow(unused_imports)]
pub use types::{Activity, PromptKind, ScreenTail};
pub(crate) use watchdog::spawn as spawn_terminal_watchdog;

/// The worker's opening message as a launch prompt, when the vendor can accept
/// one on the command line. A message that begins with `-` or is too long is not
/// deliverable this way; such an agent falls through rather than mis-launching.
pub fn launch_prompt(opening: &str) -> Option<String> {
    crate::terminal_agents::launch_prompt_is_deliverable(opening).then(|| opening.to_string())
}

#[cfg(test)]
#[path = "terminal/stop_boundary_tests.rs"]
mod stop_boundary_tests;
