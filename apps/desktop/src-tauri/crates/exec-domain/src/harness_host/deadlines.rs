//! Deadline policy for the Harness Host seam.
//!
//! The values are generated from `packages/core/src/harness-host/deadlines.ts`,
//! which is canonical for both languages, and `npm run protocol:check` fails the
//! build if this file drifts from the policy the renderer enforces. That matters
//! because the original defect was a client deadline that expired *before* the
//! backend bound it was supervising, which turned a slow phase into a false
//! "Exec needs to restart".
//!
//! Each bound is enforced where its phase runs. A wrapper timeout cannot cancel
//! blocking work, so the composed native deadline is a backstop that guarantees
//! the caller hears something, not a mechanism that stops work.

include!("deadlines.generated.rs");
