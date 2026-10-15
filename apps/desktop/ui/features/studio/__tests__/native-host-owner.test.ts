// Adversarial owning self-tests of the fixture OWNER (contracts 11.10.1): construction/open failure, delayed blob-decode
// cleanup, restart/disposal/request races, uncertain 15 s caller vs the retained actual owner, and the 4-per-module bound.
// Finite fake children (injected `start`) and the real adapted child against a disposable fake host script. Results are recorded by
// the supervisor in the manifest proof ledger.
import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { expect, test, vi } from "vitest";
import { startChild } from "./support/native-host-child.js";
import { makeFakeHost } from "./support/fake-host-script.js";
import { createGatedBlob, type GatedBlob } from "./support/gated-blob.js";
import { createNativeHostFixture, liveOwnerCount, MAX_FIXTURES, UncertainCleanupError } from "./support/native-host-port.js";

type Child = ReturnType<typeof startChild>;
const reply = (op: string): Record<string, unknown> => op === "project.open"
  ? { projectId: "cp_fake", title: "Canvas", update: "", history: { revision: 0, canUndo: false, canRedo: false, undoLabel: null, redoLabel: null },
      conflict: { externalChangedFiles: [], mergeConflicts: [] } }
  : { projectId: "cp_fake", slug: "canvas" };
/** A finite fake child whose exit and settlement are individually controllable. autoExit=false = never exits on its own. */
function fakeChild(options: { ready?: "ok" | "reject"; autoExit?: boolean; request?: (op: string) => Promise<Record<string, unknown>> } = {}) {
  let exit!: (code: number | null) => void;
  let settle!: () => void;
  const exited = new Promise<number | null>((resolve) => { exit = resolve; });
  const settled = new Promise<void>((resolve) => { settle = resolve; });
  const log = { kill: 0, shutdown: 0 };
  const auto = options.autoExit !== false;
  const child = {
    ready: options.ready === "reject" ? Promise.reject(new Error("ready failed")) : Promise.resolve({}),
    events: [] as Array<Record<string, unknown>>,
    message: async () => ({}),
    request: async (op: string) => (options.request ? options.request(op) : reply(op)),
    shutdown: async () => { log.shutdown++; if (auto) { exit(0); settle(); } return exited; },
    exited, settled,
    kill: () => { log.kill++; if (auto) { exit(null); settle(); } return true; },
  } as unknown as Child;
  child.ready.catch(() => undefined);
  return { child, log, releaseExit: () => exit(null), releaseSettled: settle, releaseAll: () => { exit(null); settle(); } };
}
const quick = { readyMs: 100, cleanupMs: 100 };
const make = (fake: ReturnType<typeof fakeChild>, spawns: { n: number; roots: string[] } = { n: 0, roots: [] }, extra = {}) =>
  createNativeHostFixture({ hostDir: "unused", timeouts: quick, ...extra,
    start: (blobDir: string) => { spawns.n++; spawns.roots.push(dirname(blobDir)); return fake.child; } });

test("the cleanup owner is registered BEFORE spawn: a throwing start leaves no directory or registration", async () => {
  const seen = { registeredDuringStart: 0, roots: [] as string[] };
  await expect(createNativeHostFixture({ hostDir: "unused", timeouts: quick, start: (blobDir: string) => {
    seen.registeredDuringStart = liveOwnerCount(); seen.roots.push(dirname(blobDir)); throw new Error("spawn exploded");
  } })).rejects.toThrow("spawn exploded");
  expect(seen.registeredDuringStart).toBe(1);
  expect(existsSync(seen.roots[0] ?? "")).toBe(false);
  expect(liveOwnerCount()).toBe(0);
});

test.each([
  ["ready", { ready: "reject" as const }, "ready failed"],
  ["create", { request: async (op: string) => { if (op === "project.create") throw new Error("create failed"); return reply(op); } }, "create failed"],
  ["open", { request: async (op: string) => { if (op === "project.open") throw new Error("open failed"); return reply(op); } }, "open failed"],
])("%s failure retires the child, awaits exit+settlement, removes only its root and leaves nothing registered", async (_name, options, message) => {
  const fake = fakeChild(options); const spawns = { n: 0, roots: [] as string[] };
  await expect(make(fake, spawns)).rejects.toThrow(message);
  expect(fake.log.kill + fake.log.shutdown).toBeGreaterThan(0);
  expect(existsSync(spawns.roots[0] ?? "")).toBe(false);
  expect(liveOwnerCount()).toBe(0);
});

// REAL filesystem gate (named pipe, see support/gated-blob.ts): the copied child's accepted readFile blocks in the kernel, no module mock.
test.skipIf(process.platform === "win32")("delayed blob-decode cleanup: the root is NOT deleted while an accepted decode is outstanding, then is, without more caller action", async () => {
  const fake = await makeFakeHost({ mode: "blob-then-exit", lifeMs: 15_000 });
  const roots: string[] = [];
  let gated: GatedBlob | undefined;
  try {
    await expect(createNativeHostFixture({ hostDir: fake.dir, timeouts: { readyMs: 5_000, cleanupMs: 300 },
      start: (blobDir, studio) => {
        roots.push(dirname(blobDir));
        gated = createGatedBlob(blobDir, "gated-blob", JSON.stringify({ k: "v" }));
        return startChild(blobDir, studio);
      },
    })).rejects.toBeInstanceOf(AggregateError);                          // setup failed AND cleanup is uncertain
    const root = roots[0] ?? "";
    expect(existsSync(root)).toBe(true);                                 // physical exit alone is not enough to delete
    expect(liveOwnerCount()).toBe(1);                                    // stays registered; the retained task owns it
    await gated?.release();                                              // the owned writer lets the accepted decode finish
    await vi.waitFor(() => expect(existsSync(root)).toBe(false), { timeout: 10_000 });
    await vi.waitFor(() => expect(liveOwnerCount()).toBe(0), { timeout: 10_000 });
  } finally {
    await gated?.dispose();                                              // release first (idempotent), so no decode or thread stays blocked
    const settlement = await vi.waitFor(() => expect(liveOwnerCount()).toBe(0), { timeout: 15_000 })
      .then(() => undefined, (error: unknown) => ({ error }));
    if (settlement) {                                                    // uncertain: never swallowed, nothing removed
      throw new AggregateError([settlement.error], "Owner did not settle; the fake host directory is retained for the module afterEach owner");
    }
    await fake.remove();                                                 // only after the owner proved settlement
  }
});

test("uncertain exit: the 15 s caller bound fails but the ACTUAL owner, child and directory are retained until real settlement; no replacement child", async () => {
  const fake = fakeChild({ autoExit: false });
  const spawns = { n: 0, roots: [] as string[] };
  const fx = await make(fake, spawns);
  const root = spawns.roots[0] ?? "";
  await expect(fx.kill()).rejects.toBeInstanceOf(UncertainCleanupError);    // a kill signal is not exit evidence
  expect(fx.state()).toBe("uncertain");
  await expect(fx.restart()).rejects.toThrow("cannot restart");
  await expect(fx.dispose()).rejects.toBeInstanceOf(UncertainCleanupError);
  await expect(fx.dispose()).rejects.toBeInstanceOf(UncertainCleanupError); // the SAME retained task, never a second one
  expect(existsSync(root)).toBe(true);
  expect(spawns.n).toBe(1);
  fake.releaseExit();                                                         // exit alone: stdio/decodes still unsettled
  await new Promise((resolve) => setTimeout(resolve, 150));
  expect(existsSync(root)).toBe(true);
  fake.releaseSettled();
  await vi.waitFor(() => expect(existsSync(root)).toBe(false), { timeout: 5_000 });
  await vi.waitFor(() => expect(fx.state()).toBe("disposed"), { timeout: 5_000 });
  expect(liveOwnerCount()).toBe(0);
});

test("disposal wins a race with restart synchronously: admission closes at once, no replacement child, root removed", async () => {
  const fake = fakeChild(); const spawns = { n: 0, roots: [] as string[] };
  const fx = await make(fake, spawns);
  const restarting = fx.restart();
  restarting.catch(() => undefined);                                         // its rejection is expected; attach before any await
  const disposing = fx.dispose();                                            // same tick
  expect(fx.state()).toBe("disposing");
  await expect(fx.call("sync.stateVector")).rejects.toThrow("not accepting");
  expect(() => fx.events()).toThrow("not accepting");
  await expect(fx.restart()).rejects.toThrow("cannot restart");
  await expect(fx.kill()).rejects.toThrow("not accepting");
  await expect(fx.dispose()).resolves.toBeUndefined();                       // singleflight on the retained task
  await Promise.allSettled([restarting, disposing]);
  expect(spawns.n).toBe(1);
  expect(fx.state()).toBe("disposed");
  expect(existsSync(spawns.roots[0] ?? "")).toBe(false);
});

test("restart is singleflight (identical promise), refuses requests while in flight, and only then spawns the replacement", async () => {
  const first = fakeChild(); const second = fakeChild();
  const children = [first.child, second.child]; const spawns = { n: 0, roots: [] as string[] };
  const fx = await createNativeHostFixture({ hostDir: "unused", timeouts: quick,
    start: (blobDir: string) => { spawns.n++; spawns.roots.push(dirname(blobDir)); return children.shift()!; } });
  const a = fx.restart(); const b = fx.restart();
  expect(b).toBe(a);
  expect(fx.state()).toBe("restarting");
  await expect(fx.call("sync.stateVector")).rejects.toThrow("not accepting");
  await a;
  expect(fx.state()).toBe("running");
  expect(spawns.n).toBe(2);
  expect(first.log.shutdown).toBe(1);
  await fx.dispose();
});

test("at most four fixtures per module; the fifth is refused and a disposed slot is reusable", async () => {
  const all: Array<Awaited<ReturnType<typeof make>>> = [];
  for (let i = 0; i < MAX_FIXTURES; i++) all.push(await make(fakeChild()));
  await expect(make(fakeChild())).rejects.toThrow(`At most ${MAX_FIXTURES}`);
  expect(liveOwnerCount()).toBe(MAX_FIXTURES);
  await all[0]?.dispose();
  const again = await make(fakeChild());
  all.push(again);
  for (const fx of all) await fx.dispose();
  expect(liveOwnerCount()).toBe(0);
});

// Concurrent admission: createHostOwner once checked live.size BEFORE its awaited mkdtemp, so concurrent creations all read 0.
// The supervisor's actual baseline assertion RED (live 5 > cap 4) is proof-logs/native-host-admission-owning-baseline.*; the
// synchronous starting-slot reservation in support/native-host-owner.ts is the applied repair for this unchanged assertion.
test("parallel creation admits at most four fixtures: five concurrent creations leave exactly one refused", async () => {
  const settled = await Promise.allSettled(Array.from({ length: MAX_FIXTURES + 1 }, () => make(fakeChild())));
  const admitted = settled.filter((result): result is PromiseFulfilledResult<Awaited<ReturnType<typeof make>>> => result.status === "fulfilled");
  const refused = settled.filter((result): result is PromiseRejectedResult => result.status === "rejected");
  expect(liveOwnerCount()).toBeLessThanOrEqual(MAX_FIXTURES);
  expect(admitted).toHaveLength(MAX_FIXTURES);
  expect(refused).toHaveLength(1);
  expect(String(refused[0]?.reason)).toContain(`At most ${MAX_FIXTURES}`);
  for (const result of admitted) await result.value.dispose();
  expect(liveOwnerCount()).toBe(0);
  const again = await make(fakeChild());                                   // the refused creation left no reservation behind
  await again.dispose();
});

test("starting slots are released on creation failure and cleanup: four concurrent failing creations leave room for four successful ones", async () => {
  const failing = await Promise.allSettled(Array.from({ length: MAX_FIXTURES }, () =>
    createNativeHostFixture({ hostDir: "unused", timeouts: quick, start: () => { throw new Error("spawn exploded"); } })));
  expect(failing.every((result) => result.status === "rejected")).toBe(true);
  expect(liveOwnerCount()).toBe(0);                                          // failed owners were disposed and unregistered
  const ok = await Promise.all(Array.from({ length: MAX_FIXTURES }, () => make(fakeChild())));
  expect(liveOwnerCount()).toBe(MAX_FIXTURES);                               // no starting slot leaked from the failures
  for (const fx of ok) await fx.dispose();
  expect(liveOwnerCount()).toBe(0);
});

test("a refused concurrent creation does not consume a slot: after the fifth is refused, a disposed slot admits exactly one more", async () => {
  const settled = await Promise.allSettled(Array.from({ length: MAX_FIXTURES + 1 }, () => make(fakeChild())));
  const admitted = settled.filter((result): result is PromiseFulfilledResult<Awaited<ReturnType<typeof make>>> => result.status === "fulfilled");
  expect(admitted).toHaveLength(MAX_FIXTURES);
  await admitted[0]?.value.dispose();
  const next = await make(fakeChild());
  await expect(make(fakeChild())).rejects.toThrow(`At most ${MAX_FIXTURES}`);
  await next.dispose();
  for (const result of admitted.slice(1)) await result.value.dispose();
  expect(liveOwnerCount()).toBe(0);
});

test("event waits must be positive and finite; a short wait times out promptly", async () => {
  const fx = await make(fakeChild());
  for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) await expect(fx.waitForEvent(() => true, bad)).rejects.toThrow(RangeError);
  await expect(fx.waitForEvent(() => false, 50)).rejects.toThrow("timed out");
  await fx.dispose();
});
