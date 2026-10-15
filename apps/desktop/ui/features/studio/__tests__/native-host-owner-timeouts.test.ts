// Regression for the fixture OWNER timeout overrides (TIMEOUT-VALIDATION-PROPOSAL.md). Supervisor's actual baseline against the
// unvalidated owner: 23 assertion REDs + 8 healthy controls of 31 (proof-logs/native-host-timeout-override-baseline.*). The minimal
// `resolveTimeouts` repair (validated before admission/reservation/mkdtemp) is applied in support/native-host-owner.ts; GREEN is the
// supervisor's to report. The accepted-boundary controls and the existing test-only override values pass before AND after.
// Ownership: the OS temp directory is redirected (per file, restored in finally) to an owned sandbox; every erroneously returned owner is
// disposed ONCE and then awaited (<= 15 s) until its actual state is `disposed` (a caller bound shorter than the real removal is a legitimate
// timeout, not a physical failure); if any owner is still uncertain the sandbox is RETAINED and the failure names its path. The stub `start`
// throws if called, so no child can be spawned. The first control proves the TMPDIR redirect really takes effect in this VM pool.
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { startChild } from "./support/native-host-child.js";
import { createHostOwner, liveOwnerCount, MAX_FIXTURES, type HostOwner, type Timeouts } from "./support/native-host-owner.js";
import { createNativeHostFixture } from "./support/native-host-port.js";

type Child = ReturnType<typeof startChild>;
const created: HostOwner[] = [];
let sandbox = "";
let previousTmp: string | undefined;

beforeEach(async () => {
  sandbox = await mkdtemp(join(tmpdir(), "exec-studio-timeout-sandbox-"));
  previousTmp = process.env.TMPDIR;
  process.env.TMPDIR = sandbox;                                       // os.tmpdir() reads it on every call: owner roots land in the sandbox
});
/** ONE dispose, then a finite wait for the retained actual owner. No retries; true only when the owner proved `disposed`. */
async function settleOwner(owner: HostOwner): Promise<boolean> {
  try { await owner.dispose(); } catch { /* a caller bound shorter than the real removal: the retained task keeps running */ }
  if (owner.state() === "disposed") return true;
  return vi.waitFor(() => expect(owner.state()).toBe("disposed"), { timeout: 15_000 }).then(() => true, () => false);
}
/** Settles every created owner; settled ones leave `created`, uncertain ones stay retained and are returned. */
async function releaseCreated(): Promise<HostOwner[]> {
  const uncertain: HostOwner[] = [];
  for (const owner of [...created]) {
    if (await settleOwner(owner)) created.splice(created.indexOf(owner), 1); else uncertain.push(owner);
  }
  return uncertain;
}
afterEach(async () => {
  let uncertain: HostOwner[] = [];
  try { uncertain = await releaseCreated(); }
  finally { if (previousTmp === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = previousTmp; }
  if (uncertain.length)                                              // never delete the parent of an owner that may still be removing its root
    throw new AggregateError(uncertain.map((owner) => new Error(`owner root ${owner.root()} is not proven removed`)),
      `Owner cleanup is uncertain; the sandbox ${sandbox} is retained`);
  await rm(sandbox, { recursive: true, force: true });
});

const neverStart = () => vi.fn(() => { throw new Error("start must never be called"); }) as unknown as typeof startChild & ReturnType<typeof vi.fn>;
async function attempt(overrides: Partial<Timeouts>) {
  const start = neverStart();
  try {
    const owner = await createHostOwner(start, "unused", overrides);
    created.push(owner);                                              // erroneously accepted: disposed in afterEach
    return { owner, start, error: undefined as unknown };
  } catch (error) { return { owner: undefined, start, error }; }
}

// Control (passes before AND after): the redirect is real, so the empty-sandbox assertions below are meaningful. If this fails the
// fixture assumption about process.env/os.tmpdir() in the VM pool is wrong: a fixture failure, not RED.
test("control: an accepted owner's root is allocated inside the owned sandbox", async () => {
  const result = await attempt({});
  expect(result.error).toBeUndefined();
  expect(result.owner?.root().startsWith(sandbox)).toBe(true);
  expect(await readdir(sandbox)).toHaveLength(1);
});

const INVALID: Array<[string, unknown]> = [
  ["zero", 0], ["negative", -1], ["NaN", Number.NaN], ["Infinity", Number.POSITIVE_INFINITY], ["-Infinity", Number.NEGATIVE_INFINITY],
  ["above 15 s", 15_001], ["huge", Number.MAX_SAFE_INTEGER], ["numeric string", "100"], ["null", null], ["object", {}],
];
const KEYS = ["readyMs", "cleanupMs"] as const;
const rows = KEYS.flatMap((key) => INVALID.map(([label, value]) => [key, label, value] as const));

test.each(rows)("%s = %s is rejected with a RangeError BEFORE any directory, owner, registration or start", async (key, _label, value) => {
  const result = await attempt({ [key]: value } as Partial<Timeouts>);
  expect(result.owner, "an invalid timeout must be rejected before an owner exists").toBeUndefined();
  expect(result.error).toBeInstanceOf(RangeError);
  expect(String((result.error as Error).message)).toContain(key);
  expect(result.start).not.toHaveBeenCalled();
  expect(liveOwnerCount()).toBe(0);
  expect(await readdir(sandbox)).toEqual([]);                         // nothing was allocated
});

test("validation runs BEFORE admission: at the cap, an invalid timeout is a RangeError, not a capacity refusal", async () => {
  for (let i = 0; i < MAX_FIXTURES; i++) created.push(await createHostOwner(neverStart(), "unused", {}));
  expect(liveOwnerCount()).toBe(MAX_FIXTURES);
  const result = await attempt({ readyMs: Number.NaN });
  expect(result.error).toBeInstanceOf(RangeError);                    // today: the capacity Error wins because nothing validates
  expect(result.owner).toBeUndefined();
  expect(liveOwnerCount()).toBe(MAX_FIXTURES);
});

test("rejections leave no starting reservation: after many invalid attempts the full cap of valid owners still fits", async () => {
  for (const [, value] of INVALID) await attempt({ cleanupMs: value as number });
  expect(await releaseCreated()).toEqual([]);                         // anything erroneously accepted above is proven released first
  const valid = await Promise.all(Array.from({ length: MAX_FIXTURES }, () => createHostOwner(neverStart(), "unused", { readyMs: 100, cleanupMs: 100 })));
  created.push(...valid);
  expect(liveOwnerCount()).toBe(MAX_FIXTURES);
});

test("the fixture port forwards the same validation: no start, no registration, no directory", async () => {
  const start = neverStart();
  let accepted: Awaited<ReturnType<typeof createNativeHostFixture>> | undefined;
  const failure = await createNativeHostFixture({ hostDir: "unused", start, timeouts: { readyMs: Number.NaN } }).then(
    (fixture) => { accepted = fixture; return undefined; }, (error: unknown) => error);
  try {
    expect(failure).toBeInstanceOf(RangeError);                      // today the stub's "start must never be called" Error surfaces instead
    expect(start).not.toHaveBeenCalled();
    expect(liveOwnerCount()).toBe(0);
    expect(await readdir(sandbox)).toEqual([]);
  } finally { await accepted?.dispose(); }
});

// An explicit `undefined` must mean "use the default": today the spread overwrites the 15 s default with undefined and the ready
// bound becomes ~1 ms (setTimeout(undefined)).
test("an explicit undefined readyMs keeps the 15 s default (the child is still starting 250 ms later)", async () => {
  let readyNow!: () => void;
  const ready = new Promise<Record<string, unknown>>((resolve) => { readyNow = () => resolve({}); });
  const exited = Promise.resolve(null);
  const child = { ready, events: [], message: async () => ({}), request: async () => ({}), shutdown: async () => 0,
    exited, settled: Promise.resolve(), kill: () => true } as unknown as Child;
  const owner = await createHostOwner((() => child) as unknown as typeof startChild, "unused", { readyMs: undefined, cleanupMs: 100 });
  created.push(owner);
  const spawning = owner.spawnReady(join(owner.root(), "blobs"));
  const early = await Promise.race([spawning.then(() => "settled", () => "rejected"), new Promise<string>((r) => setTimeout(() => r("pending"), 250))]);
  expect(early).toBe("pending");
  readyNow();
  await spawning;
});

// ---- controls (pass before AND after): accepted values, including every test-only override the existing controls use ----
test.each<[string, Partial<Timeouts>]>([
  ["defaults", {}],
  ["exactly 15 s", { readyMs: 15_000, cleanupMs: 15_000 }],
  ["the smallest practical values", { readyMs: 1, cleanupMs: 1 }],
  ["fractional", { readyMs: 0.5, cleanupMs: 14_999.5 }],
  ["existing uncertain/timeout controls", { readyMs: 100, cleanupMs: 100 }],
  ["existing delayed-decode control", { readyMs: 5_000, cleanupMs: 300 }],
])("accepted: %s", async (_label, overrides) => {
  const result = await attempt(overrides);
  expect(result.error).toBeUndefined();
  expect(result.owner?.state()).toBe("starting");
  expect(liveOwnerCount()).toBe(1);
  expect(result.start).not.toHaveBeenCalled();                        // creating an owner never spawns
});
