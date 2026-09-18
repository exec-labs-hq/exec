/**
 * Deadline policy for the Harness Host seam. Canonical for both languages.
 *
 * Card A: `planning/features/2026-08-12-harness-request-admission-correctness.md`.
 *
 * Why this file exists
 * --------------------
 * The renderer used to bound a harness command at 45 s while the desktop bounded
 * only its bridge hop at 60 s, so the client always gave up first and reported
 * the whole application as unavailable. Fixing that by hand-copying a number
 * into the renderer would have been untestable: comparing two hand-written
 * constants proves nothing about drift.
 *
 * So the totals here are *derived*, never chosen:
 *
 * ```text
 *   native deadline = sum(enforced phase bounds) + scheduling margin
 *   client deadline = native deadline + IPC delivery grace
 * ```
 *
 * Every phase bound below is enforced at the site where that phase runs, because
 * a wrapper timeout cannot cancel a blocking operation. Measurement validates a
 * phase bound; it never sets the total.
 *
 * The Rust constants are generated from this file by
 * `packages/core/scripts/gen-protocol.mjs`, and `npm run protocol:check` fails
 * the build if they drift.
 */

/**
 * Enforced bounds for each phase a bridge-path command can pass through.
 *
 * Each entry names where it is enforced. A phase without its own enforcement
 * point must not appear here, because the composed total would then be fiction.
 * That rule is why crash-recovery work has no entry of its own: it cannot be
 * interrupted, so only the wait for it is bounded, under `recoveryLock`.
 */
export const HARNESS_PHASE_BOUNDS_MS = {
  /** `bridge.rs` HANDSHAKE_TIMEOUT: spawning the host and reading `ready`. */
  handshake: 10_000,
  /** `runtime.rs`: waiting for another caller's in-progress start to finish. */
  startWait: 12_000,
  /**
   * `runtime.rs`: acquiring the artifact recovery gate.
   *
   * Sized to outlast a full crash-recovery pass by whoever holds it, because
   * that work is synchronous SQLite work that cannot be interrupted part way.
   * Waiting for the holder is the only thing this side can bound, so this is the
   * bound that must cover it.
   */
  recoveryLock: 20_000,
  /** `store.rs` busy_timeout: contended SQLite work inside one command. */
  sqlite: 5_000,
  /** `bridge.rs` REQUEST_TIMEOUT: the correlated request/response hop. */
  bridgeRequest: 60_000,
} as const;

/** Thread scheduling and lock hand-off slack between phases. */
export const HARNESS_SCHEDULING_MARGIN_MS = 5_000;

/**
 * Slack for the IPC round trip itself.
 *
 * The client deadline exists for exactly one failure the desktop cannot report:
 * a round trip that never completes. It must therefore sit above every bound the
 * desktop enforces, or it fires first and misattributes a slow phase as a dead
 * application.
 */
export const HARNESS_IPC_DELIVERY_GRACE_MS = 10_000;

/** Sum of enforced phase bounds plus margin. Derived, never chosen. */
export const HARNESS_NATIVE_DEADLINE_MS =
  Object.values(HARNESS_PHASE_BOUNDS_MS).reduce((total, bound) => total + bound, 0)
  + HARNESS_SCHEDULING_MARGIN_MS;

/** What a renderer allows a bridge-path command before declaring the host silent. */
export const HARNESS_CLIENT_DEADLINE_MS =
  HARNESS_NATIVE_DEADLINE_MS + HARNESS_IPC_DELIVERY_GRACE_MS;

/** No accepted non-user-paced harness progress may be absent for this long. */
export const HARNESS_TURN_IDLE_TIMEOUT_MS = 10 * 60 * 1000;

/** A turn never runs indefinitely, even when a vendor continues sending noise. */
export const HARNESS_TURN_CEILING_MS = 60 * 60 * 1000;

/** Frequent enough for timely recovery without per-turn timers. */
export const HARNESS_TURN_WATCHDOG_TICK_MS = 5_000;

/** An attached but wholly idle session is retired after this full quiet window. */
export const HARNESS_SESSION_IDLE_REAPER_WINDOW_MS = 15 * 60 * 1000;

/** The native reaper polls infrequently and never creates a timer per session. */
export const HARNESS_SESSION_IDLE_REAPER_TICK_MS = 60 * 1000;

/**
 * Deadline classes.
 *
 * Only commands that can enter the bridge path carry the long deadline. Local
 * commands stay tight, because a slow SQLite read is a different failure from a
 * cold vendor start and must not inherit its patience. User-paced commands are
 * excluded from the finite watchdog entirely; they complete when a human acts.
 */
export type HarnessDeadlineClass = 'bridge_path' | 'local_only' | 'user_paced';

/** Local filesystem, Git, and SQLite work already bounded by the desktop. */
export const LOCAL_COMMAND_DEADLINE_MS = 45_000;
