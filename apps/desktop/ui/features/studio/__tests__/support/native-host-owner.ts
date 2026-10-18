// Test-only owner of ONE adapted copied child plus its owned temporary root (contracts 11.10.1). It adds lifecycle
// ownership only; the NDJSON client is the adapted copy and is never reimplemented. Not an app module.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "vitest";
import type { startChild } from "./native-host-child.js";

export type Child = ReturnType<typeof startChild>;
export type HostState = "starting" | "running" | "restarting" | "killed" | "failed" | "uncertain" | "disposed";
export type VisibleState = HostState | "disposing";
export interface Timeouts { readyMs: number; cleanupMs: number }
export const DEFAULT_TIMEOUTS: Timeouts = { readyMs: 15_000, cleanupMs: 15_000 };
export const MAX_FIXTURES = 4;
const MAX_TIMEOUT_MS = 15_000;                                       // the contract ceiling; overrides may only be SHORTER or equal

/** Each override must be undefined (default) or a finite number in (0, 15000]; anything else is a RangeError naming the key. */
function resolveTimeouts(overrides: Partial<Timeouts>): Timeouts {
  const resolved: Timeouts = { ...DEFAULT_TIMEOUTS };
  for (const key of ["readyMs", "cleanupMs"] as const) {
    const value = overrides[key];
    if (value === undefined) continue;
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || value > MAX_TIMEOUT_MS)
      throw new RangeError(`Native host timeout ${key} must be a finite number of milliseconds in (0, ${MAX_TIMEOUT_MS}]`);
    resolved[key] = value;
  }
  return resolved;
}

export class UncertainCleanupError extends Error {
  constructor(what: string) { super(`Studio host cleanup is uncertain (${what}); child, task and directory are retained`); }
}
export function within<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} timed out`)), ms); });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

export interface HostOwner {
  root(): string;
  setRoot(path: string): void;
  state(): VisibleState;
  /** The running child, or a synchronous throw while restarting/killed/failed/uncertain/disposing/disposed. */
  active(): Child;
  spawnReady(blobDir: string): Promise<void>;
  markRunning(): void;
  markFailed(): void;
  restart(blobDir: string): Promise<void>;
  kill(): Promise<void>;
  dispose(): Promise<void>;
}

/** Registered BEFORE any spawn/create/open; the module afterEach disposes whatever remains. */
const live = new Set<HostOwner>();
afterEach(async () => {
  const failures: unknown[] = [];
  for (const owner of [...live]) await owner.dispose().catch((error) => failures.push(error));
  if (failures.length) throw new AggregateError(failures, "Studio host fixture cleanup failed");
});
export const liveOwnerCount = () => live.size;
/** Starting slots: admitted synchronously BEFORE the first await, released when the owner is registered or creation fails. */
let starting = 0;

export async function createHostOwner(start: typeof startChild, hostDir: string, overrides: Partial<Timeouts> = {}): Promise<HostOwner> {
  const t = resolveTimeouts(overrides);                              // validated BEFORE admission, reservation, mkdtemp, registration and start
  // Synchronous admission: check and reservation happen in the same tick, so concurrent creations cannot all read an empty set.
  if (live.size + starting >= MAX_FIXTURES) throw new Error(`At most ${MAX_FIXTURES} native host fixtures may be live per test module`);
  starting++;
  let rootPath: string;
  try { rootPath = await mkdtemp(join(tmpdir(), "exec-studio-ui-host-")); }
  finally { starting--; }                                            // registration below follows in the same synchronous continuation
  let child: Child | null = null;
  let state: HostState = "starting";
  let disposeRequested = false;
  let restartFlight: Promise<void> | null = null;
  let killFlight: Promise<void> | null = null;
  let cleanup: Promise<void> | null = null;
  const retirements = new WeakMap<Child, Promise<void>>();
  const visible = (): VisibleState => (disposeRequested && state !== "disposed" && state !== "uncertain" ? "disposing" : state);

  /** The ACTUAL retained owner of a child's retirement: exit + stdio closure + every accepted decode. One per child. */
  function retire(c: Child, graceful: boolean): Promise<void> {
    let task = retirements.get(c);
    if (!task) {
      task = (async () => {
        if (graceful) await c.shutdown().catch(() => undefined);   // copied shutdown keeps its 10 s SIGKILL
        else { try { c.kill(); } catch { /* already gone */ } }
        await c.exited;
        await c.settled;
      })();
      retirements.set(c, task);
    }
    return task;
  }
  const bounded = (task: Promise<void>, what: string) =>
    within(task, t.cleanupMs, what).catch(() => { throw new UncertainCleanupError(what); });

  async function spawnReady(blobDir: string) {
    const next = start(blobDir, hostDir);
    child = next;
    try { await within(next.ready, t.readyMs, "Studio host ready"); }
    catch (error) {
      try { await bounded(retire(next, false), "failed child retirement"); child = null; }
      catch (retirement) { throw new AggregateError([error, retirement], "ready failed and the child cannot be proven settled"); }
      throw error;
    }
  }
  const owner: HostOwner = {
    root: () => rootPath,
    setRoot: (path) => { rootPath = path; },
    state: visible,
    active() {
      if (disposeRequested || state !== "running" || !child) throw new Error(`Studio host is not accepting requests (${visible()})`);
      return child;
    },
    spawnReady,
    markRunning() { if (!disposeRequested) state = "running"; },
    markFailed() { if (state !== "uncertain") state = "failed"; },
    restart(blobDir) {
      if (disposeRequested) return Promise.reject(new Error("Studio host cannot restart (disposing)"));
      if (restartFlight) return restartFlight;
      const old = child;
      if (state !== "running" || !old) return Promise.reject(new Error(`Studio host cannot restart (${visible()})`));
      state = "restarting";                                         // synchronous admission fence
      restartFlight = (async () => {
        try { await bounded(retire(old, true), "old child retirement"); }
        catch (error) { state = "uncertain"; throw error; }          // never spawn while the old owner is unsettled
        child = null;
        if (disposeRequested) throw new Error("Disposal requested: replacement child not spawned");
        try { await spawnReady(blobDir); } catch (error) { state = "failed"; throw error; }
        if (!disposeRequested) state = "running";
      })().finally(() => { restartFlight = null; });
      return restartFlight;
    },
    kill() {
      const c = owner.active();                                     // throws synchronously; the async port turns it into a rejection
      state = "killed";
      killFlight = (async () => {
        try { await bounded(retire(c, false), "killed child retirement"); child = null; }
        catch (error) { state = "uncertain"; throw error; }          // a kill signal is not exit evidence
      })().finally(() => { killFlight = null; });
      return killFlight;
    },
    dispose() {
      if (state === "disposed") return Promise.resolve();
      disposeRequested = true;                                       // synchronous fence: disposal wins races
      if (!cleanup) {
        const settledTask: Promise<void> = (async () => {
          await Promise.allSettled([restartFlight, killFlight]);
          const c = child;
          if (c) await retire(c, state === "running" || state === "restarting");
          child = null;
        })();
        const fullTask: Promise<void> = settledTask.then(async () => {
          await rm(rootPath, { recursive: true, force: true });      // only this owned directory, only after settlement
          live.delete(owner);
          state = "disposed";
        });
        const task = within(settledTask, t.cleanupMs, "fixture cleanup").then(() => fullTask);
        cleanup = task;
        void fullTask.then(() => undefined, () => undefined).finally(() => { if (cleanup === task) cleanup = null; });
      }
      return cleanup.catch((error) => {
        if (state !== "disposed") state = "uncertain";
        throw error instanceof Error && error.message.endsWith("timed out") ? new UncertainCleanupError("caller timeout; task retained") : error;
      });
    },
  };
  live.add(owner);                                                   // registered before any spawn/create/open
  return owner;
}
