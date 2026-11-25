//! Paid image generation: bounded real-work ownership (contracts 13.3).

mod begin;
mod catalog;
pub(crate) mod device_default;
mod effects;
mod effects_audio;
mod effects_transcribe;
mod errors;
mod fences;
mod job;
mod memory;
mod outputs;
mod outputs_binary;
#[cfg(test)]
mod outputs_binary_tests;
mod picker;
mod reads;
mod registry;
mod request;
mod runner;
mod runner_audio;
mod runner_transcribe;
mod settings;
mod status;

#[cfg(test)]
mod audio_parity_tests;
#[cfg(test)]
mod audio_retention_tests;
#[cfg(test)]
mod audio_test_support;
#[cfg(test)]
mod audio_tests;
#[cfg(test)]
mod transcribe_http_tests;
#[cfg(test)]
mod transcribe_tests;

#[cfg(test)]
#[path = "quarantine_pure_tests.rs"]
mod begin_settings_tests;
#[cfg(test)]
mod catalog_deadline_tests;
#[cfg(test)]
mod catalog_tests;
#[cfg(test)]
mod drive_failure_tests;
#[cfg(test)]
mod drive_support;
#[cfg(test)]
mod drive_tests;
#[cfg(test)]
mod errors_tests;
#[cfg(test)]
mod glue_support;
#[cfg(test)]
mod glue_tests;
#[cfg(test)]
mod outputs_tests;
#[cfg(test)]
mod picker_tests;
#[cfg(test)]
mod post_tests;
#[cfg(test)]
mod pure_tests;
#[cfg(test)]
mod registry_tests;
#[cfg(test)]
mod retention_tests;
#[cfg(test)]
mod retry_tests;
#[cfg(test)]
mod test_server;

// Console and the MCP generation tools use `begin_and_spawn`; both pickers use
// `catalog_for_picker`; MCP status uses `wait`.
#[cfg(test)]
pub(in crate::studio) use begin::send_begin;
pub(crate) use begin::{begin_and_spawn, BeginInput, Start};
pub(crate) use catalog::{PersonChips, Saved as SavedForModels};
pub(crate) use picker::{
    canvas_default, catalog_for_kind_picker_refresh, catalog_for_picker_refresh,
};
pub(crate) use settings::saved_for_kind;
// The failure-only settlement entry is exercised through the real Host fixture that lives in
// `retained_file_call` (contracts 13.6); visible to `studio` only, and only for tests.
#[cfg(test)]
pub(in crate::studio) use job::settle_failure;
pub(crate) use job::Capability;
#[allow(unused_imports)] // consumed by the S9 retained provider (root-owned merge)
pub(crate) use job::Recheck;
#[allow(unused_imports)] // consumed by the S9 canvas_generation_status route
pub(crate) use status::wait as wait_status;

#[allow(unused_imports)] // first callers are the generation runner and StudioState wiring
pub(crate) use memory::{reservation_units, MemoryBudget, BUDGET_BYTES, BUDGET_UNITS, UNIT_BYTES};
#[allow(unused_imports)]
pub(crate) use registry::{GenerationRegistry, Slot, WorkHold, PER_USER, TOTAL};

/// Test-only access to the pure begin steps and fakes for the MCP done-check (S11).
#[cfg(test)]
pub(in crate::studio) mod testing {
    pub(in crate::studio) use super::reads::{resolve, source};
    pub(in crate::studio) use super::request::{begin_args, host_request, Start};
    pub(in crate::studio) use super::retry_tests::{deadline, FakeReads};
}
