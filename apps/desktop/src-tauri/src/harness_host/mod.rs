//! Harness Host module — the host side of the external coding-harness seam.
//!
//! Feature: `planning/features/2026-07-30-harness-host.md`.
//! Decision: `planning/decisions/2026-07-30-harness-host-runtime-boundary.md`.
//!
//! Exec is not a coding agent. It hosts other people's coding harnesses. This
//! module is the whole boundary between the desktop app and those harnesses:
//!
//! - `protocol` is the generated message dictionary both sides share, plus the
//!   ordering and priority rules the generated types cannot express.
//! - `bridge` (T3) supervises the Harness Host child process, validates every
//!   inbound frame, appends durable history through the conversation ledger, and
//!   forwards typed events to the renderer.
//!
//! Trust boundary: Rust owns process trees, the keychain, worktree validation,
//! and SQLite. TypeScript owns vendor protocol clients. React owns rendering.
//! No layer reaches past its neighbour.

#[allow(unused_imports)]
pub use exec_domain::harness_host::{bridge, deadlines, protocol};
/// Deadline policy generated from `packages/core/src/harness-host/deadlines.ts`.
///
/// Every phase bound is enforced where that phase runs; the native deadline is
/// their sum plus scheduling margin. `npm run protocol:check` fails the build if
/// this file drifts from the policy the renderer enforces.
#[allow(unused_imports)]
pub(crate) use exec_domain::harness_host::{commit_health, diagnostics};
