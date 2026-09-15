//! Central reliability policy defaults. Policies are values (rather than
//! scattered sleeps) so tests can inject short deterministic durations.

use std::time::Duration;

#[derive(Debug, Clone, Copy)]
pub struct OperationPolicy {
    pub inactivity_timeout: Duration,
    pub hard_timeout: Duration,
    pub cancel_grace: Duration,
    pub cleanup_timeout: Duration,
}

pub const GIT_CLONE: OperationPolicy = OperationPolicy {
    inactivity_timeout: Duration::from_secs(5 * 60),
    hard_timeout: Duration::from_secs(30 * 60),
    cancel_grace: Duration::from_secs(2),
    cleanup_timeout: Duration::from_secs(5),
};

pub const SCAFFOLD: OperationPolicy = OperationPolicy {
    inactivity_timeout: Duration::from_secs(3 * 60),
    hard_timeout: Duration::from_secs(20 * 60),
    cancel_grace: Duration::from_secs(2),
    cleanup_timeout: Duration::from_secs(5),
};

pub const REGISTER_REPOSITORY: OperationPolicy = OperationPolicy {
    inactivity_timeout: Duration::from_secs(60),
    hard_timeout: Duration::from_secs(5 * 60),
    cancel_grace: Duration::from_secs(2),
    cleanup_timeout: Duration::from_secs(5),
};

pub const FINITE_GIT: OperationPolicy = OperationPolicy {
    inactivity_timeout: Duration::from_secs(10),
    hard_timeout: Duration::from_secs(30),
    cancel_grace: Duration::from_secs(2),
    cleanup_timeout: Duration::from_secs(5),
};

pub const WORKTREE: OperationPolicy = OperationPolicy {
    inactivity_timeout: Duration::from_secs(60),
    hard_timeout: Duration::from_secs(5 * 60),
    cancel_grace: Duration::from_secs(2),
    cleanup_timeout: Duration::from_secs(5),
};

/// One Git object-database step taken to capture or export an AI review input.
///
/// The inactivity deadline deliberately equals the hard deadline. `git add -A`,
/// `write-tree`, and `checkout-index` are silent by design: they emit nothing
/// until they finish, so an inactivity deadline shorter than the hard one would
/// terminate a large but perfectly healthy capture and report it as a stall.
/// The single 30-second bound is the review preparation budget, and it is the
/// only deadline that applies here.
pub const REVIEW_CAPTURE: OperationPolicy = OperationPolicy {
    inactivity_timeout: Duration::from_secs(30),
    hard_timeout: Duration::from_secs(30),
    cancel_grace: Duration::from_secs(2),
    cleanup_timeout: Duration::from_secs(5),
};

/// Fanning one exported review source directory out to a second reviewer.
///
/// Separate from [`REVIEW_CAPTURE`] because a copy is bounded by disk
/// throughput rather than by Git, and separate from [`WORKTREE`] because the
/// review budget caps the input at 512 MiB per run. Two minutes is generous for
/// that ceiling on a copy-on-write clone and still finite on the plain-copy
/// fallback.
pub const REVIEW_EXPORT: OperationPolicy = OperationPolicy {
    inactivity_timeout: Duration::from_secs(2 * 60),
    hard_timeout: Duration::from_secs(2 * 60),
    cancel_grace: Duration::from_secs(2),
    cleanup_timeout: Duration::from_secs(5),
};

/// One vendor-owned browser or device authorization flow.
///
/// It is intentionally separate from finite file operations: a person may need
/// several minutes to finish consent in their browser, but the process remains
/// fully supervised and is still terminated when Exec exits.
pub const HARNESS_AUTH: OperationPolicy = OperationPolicy {
    inactivity_timeout: Duration::from_secs(10 * 60),
    hard_timeout: Duration::from_secs(15 * 60),
    cancel_grace: Duration::from_secs(2),
    cleanup_timeout: Duration::from_secs(5),
};

/// Wall-clock budget for terminating owned process groups during app exit.
/// Quit must stay responsive, so this is deliberately shorter than the
/// per-operation `cancel_grace`: TERM is sent to every group, and anything
/// still alive after this window is killed outright.
pub const EXIT_TEARDOWN_GRACE: Duration = Duration::from_secs(1);

pub const MAX_ACTIVE_OPERATIONS: usize = 8;
pub const MAX_RETAINED_TERMINAL_OPERATIONS: usize = 100;
pub const TERMINAL_RETENTION: Duration = Duration::from_secs(5 * 60);
