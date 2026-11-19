//! Heavy video job state machine, single-slot registry, cancellation, and startup reaper.

pub mod cancel;
pub mod keep_awake;
pub mod reaper;
pub mod registry;
pub mod state;

#[cfg(test)]
mod reaper_tests;
#[cfg(test)]
mod tests;
