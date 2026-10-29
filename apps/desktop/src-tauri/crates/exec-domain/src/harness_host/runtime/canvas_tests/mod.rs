//! Owning tests for Canvas session ownership (contracts 12.4.1 and 12.4.2).
//!
//! `admission_tests` and `clear_tests` need no process (support in `support`). `open_tests`,
//! `close_tests` and `boundary_tests` use a REAL `HarnessHostBridge` over a fake node host (support in
//! `fixture` and `gate`), so they need `node` exactly like `loop_engine/close_native_ack_tests.rs`.
//! All are specification tests of NEW ports, not fail-before-fix proofs.
mod admission_tests;
mod boundary_tests;
mod clear_tests;
mod close_tests;
mod eligibility_tests;
mod fixture;
mod gate;
mod helpers;
mod host_script;
mod open_tests;
mod support;

mod native_close_tests;
