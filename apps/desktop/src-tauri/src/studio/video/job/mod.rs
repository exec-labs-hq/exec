//! Heavy video job state machine, single-slot registry, cancellation, runner, and startup reaper.

pub mod cancel;
pub mod keep_awake;
pub(in crate::studio::video) mod metrics;
pub mod precheck;
pub mod reaper;
pub mod registry;
mod registry_types;
pub mod run;
mod run_steps;
pub mod run_types;
pub mod save;
pub mod state;
mod webkit_step;

#[cfg(test)]
mod export_e2e_tests;
#[cfg(test)]
mod export_revision_tests;
#[cfg(test)]
mod export_soak_tests;
#[cfg(test)]
mod fault_matrix_tests;
#[cfg(test)]
mod pixel_evidence;
#[cfg(test)]
mod reaper_tests;
#[cfg(test)]
mod run_cancel_tests;
#[cfg(test)]
mod run_steps_tests;
#[cfg(test)]
mod run_test_fixture;
#[cfg(test)]
mod run_tests;
#[cfg(test)]
mod tests;
