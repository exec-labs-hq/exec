/// Concurrent starter workers on this Mac.
///
/// This bounds Git and filesystem work, which is the only resource a starter
/// actually consumes. It is deliberately much smaller than the execution limits
/// below: those bound how many prepared workspaces may exist, which is a disk
/// question, not a concurrency one. Conflating the two is how one Project ends
/// up holding every slot on the machine while consuming no CPU at all.
pub const WORKER_POOL_SIZE: usize = 4;

/// Runs one Project may have executing at once.
///
/// Executing means a workspace is being prepared or is prepared and live. It is
/// a resource bound: worktrees on disk and Git work in flight. It is not a
/// bound on how much work a person may ask for, which is why a trigger that
/// meets this limit still gets a Run - the Run waits in the queue instead of
/// being thrown away. Conflating the two turned "ten at a time" into "ten,
/// ever", and a Project that reached it silently dropped every later occurrence.
pub const PROJECT_EXECUTION_LIMIT: i64 = 10;

/// Runs this Mac may have executing at once across every Project.
///
/// Five Projects' worth of the per-Project limit. It exists as a backstop
/// against a runaway, not as a rationing policy: somebody working across five
/// Projects at full tilt should never meet it, and a single busy Project cannot
/// reach it at all, so it can never starve another Project's Loops.
pub const HOST_EXECUTION_LIMIT: i64 = 5 * PROJECT_EXECUTION_LIMIT;

/// Runs one Project may have waiting to execute.
///
/// A Loop already admits at most one waiting Run at a time, so reaching this
/// needs a hundred Loops on one Project all due at once. It is the bound that
/// keeps a backlog from becoming unbounded work, and it is deliberately far
/// above anything a person would arrange on purpose: a queue limit a person can
/// hit during ordinary use is a queue limit that loses their work.
pub const PROJECT_QUEUE_LIMIT: i64 = 100;

/// Runs this Mac may have waiting to execute across every Project.
pub const HOST_QUEUE_LIMIT: i64 = 5 * PROJECT_QUEUE_LIMIT;

/// Attempts a queue job gets before it is failed. A tuned constant with a test,
/// not a database constraint: a ceiling in SQL turns exhaustion into a failed
/// write and makes retuning cost a migration.
pub const MAX_JOB_ATTEMPTS: i64 = 5;

/// Attempts an outbox row gets before it is dead-lettered for retryable errors.
pub const MAX_SYNC_ATTEMPTS: i64 = 8;

/// How long a claim is owned before another worker may take the job.
pub const LEASE_MS: i64 = 30_000;

/// Ceiling on exponential retry backoff.
pub const MAX_BACKOFF_MS: i64 = 60_000;

/// Finished Run workspaces kept visible per Project in the tree.
pub const TERMINAL_WORKSPACES_PER_PROJECT: usize = 3;

/// Admission decisions kept per Loop.
pub const DECISIONS_KEPT_PER_LOOP: i64 = 50;

/// Skipped occurrences recorded for one catch-up. A Mac closed for a month owes
/// its owner an explanation, not a month of rows: the bound keeps the diagnostic
/// from becoming the problem it is there to explain.
pub const MAX_RECORDED_SKIPS: u32 = 10;

/// Bound on one page of Runs.
pub const RUN_PAGE_LIMIT: i64 = 100;

/// Bound on one page of Loops. Far above what a person will have, and low
/// enough that a runaway cannot turn the index into an unbounded read.
pub const LOOP_PAGE_LIMIT: i64 = 500;
