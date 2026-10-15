// Adversarial owning self-tests of the ADAPTED copied child (contracts 11.10.1) against a disposable fake host script.
// Owning file; the supervisor runs it alone and records results in the manifest proof ledger. The Studio original has none of
// these guards: against it the oversize cases throw an uncaught SyntaxError and `settled` does not exist (a harness failure
// there is not RED). Actual baselines: split UTF-8 (three replacement characters) in proof-logs/native-host-utf8-owning-baseline.*.
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { startChild } from "./support/native-host-child.js";
import { makeFakeHost, type FakeHostConfig } from "./support/fake-host-script.js";
import { within } from "./support/native-host-owner.js";
import { createGatedBlob } from "./support/gated-blob.js";

const LIMIT = 2 * 1024 * 1024;
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
async function until(check: () => boolean, ms = 10_000) {
  const end = Date.now() + ms;
  while (!check()) { if (Date.now() > end) throw new Error("condition not reached in time"); await sleep(10); }
}
/** Starts the real adapted child against a fake host; ownership of child, directories and processes is registered. */
async function run(config: FakeHostConfig) {
  const fake = await makeFakeHost({ ...config, lifeMs: 15_000 });
  const blobDir = await mkdtemp(join(tmpdir(), "exec-studio-fake-blobs-"));
  const child = startChild(blobDir, fake.dir);
  cleanups.push(async () => {
    try { child.kill(); } catch { /* gone */ }
    await within(child.exited, 10_000, "fake child exit");
    await within(child.settled, 10_000, "fake child settled");
    await fake.remove();
    await rm(blobDir, { recursive: true, force: true });
  });
  return { child, blobDir };
}
const event = (child: ReturnType<typeof startChild>, name: string) => child.events.find((e) => e.name === name);
const state = (child: ReturnType<typeof startChild>) =>
  Promise.race([child.exited.then(() => "exited"), sleep(300).then(() => "alive")]);

test("retains at most 4096 events, dropping the oldest at the actual push", async () => {
  const { child } = await run({ mode: "events" });
  await until(() => event(child, "end") !== undefined);
  expect(child.events).toHaveLength(4096);
  expect((child.events[0]?.data as { n: number }).n).toBe(1);        // n=0 was dropped when the 4097th arrived
  expect(child.events.at(-1)?.name).toBe("end");
});

test("a record of exactly 2 MiB including its newline, delivered in two writes, is accepted", async () => {
  const { child } = await run({ mode: "frame-at-limit" });
  await until(() => event(child, "end") !== undefined);
  expect(event(child, "big")).toBeDefined();
  expect(await state(child)).toBe("alive");
});

test.each(["frame-over", "partial-over"] as const)("%s: an oversized record is refused BEFORE parse/retention and retires the child", async (mode) => {
  const { child } = await run({ mode });
  await within(child.exited, 10_000, "exit after violation");
  await within(child.settled, 10_000, "settled after violation");
  expect(event(child, "big")).toBeUndefined();                      // invalid JSON would have thrown uncaught if parsed first
});

test("the limit is UTF-8 bytes, not characters: fewer than 2 Mi characters but at least 2 MiB is refused", async () => {
  expect("\u20ac".repeat(Math.ceil(LIMIT / 3)).length).toBeLessThan(LIMIT);   // a character-count guard would let it through
  const { child } = await run({ mode: "multibyte-over" });
  await within(child.exited, 10_000, "exit after multibyte violation");
  await within(child.settled, 10_000, "settled");
});

test("a multibyte record just under the byte limit is accepted", async () => {
  const { child } = await run({ mode: "multibyte-under" });
  await until(() => event(child, "end") !== undefined);
  expect(event(child, "mb")).toBeDefined();
});

// Upstream `buffer += chunk` decoded each stdout Buffer chunk separately, so a split character became U+FFFD (supervisor's
// actual RED: three replacement characters). The recorded repair (H15/H16: StringDecoder on the ORIGINAL Buffer after the
// raw-byte guard, finite end flush) is applied in the copy; this unchanged assertion is the actual raw-child proof.
test("a multibyte character split across two reads decodes intact", async () => {
  const { child } = await run({ mode: "split-multibyte" });
  await until(() => event(child, "end") !== undefined);
  expect((event(child, "mb")?.data as { s: string }).s).toBe("\u20ac");
});

test("a four-byte character split across three reads decodes intact", async () => {
  const { child } = await run({ mode: "split-multibyte-4" });
  await until(() => event(child, "end") !== undefined);
  expect((event(child, "mb4")?.data as { s: string }).s).toBe("\u{1F600}");
});

test("a stream that ends inside a record refuses the pending call and retires the child (decoder flush, nothing hangs)", async () => {
  const { child } = await run({ mode: "ends-mid-record" });
  await within(child.ready, 10_000, "ready");
  await expect(child.request("probe", {})).rejects.toThrow();
  await within(child.exited, 10_000, "exit");
  await within(child.settled, 10_000, "settled");
  expect(event(child, "half")).toBeUndefined();
});

test("a parse failure refuses the pending call and retires the child (no uncaught throw)", async () => {
  const { child } = await run({ mode: "bad-json-on-request" });
  await within(child.ready, 10_000, "ready");
  await expect(child.request("probe", {})).rejects.toThrow();
  await within(child.exited, 10_000, "exit");
});

test("an accepted blob decode that fails refuses the pending call and retires the child", async () => {
  const { child } = await run({ mode: "blob-missing-on-request" });
  await within(child.ready, 10_000, "ready");
  await expect(child.request("probe", {})).rejects.toThrow();
  await within(child.exited, 10_000, "exit");
  await within(child.settled, 10_000, "settled");
});

test("stderr keeps only its 64 KiB tail in the exit error", async () => {
  const { child } = await run({ mode: "stderr-on-request" });
  await within(child.ready, 10_000, "ready");
  const failure = await child.request("probe", {}).then(() => new Error("unexpected success"), (error: Error) => error);
  expect(failure.message).toContain("END-STDERR");
  expect(failure.message.length).toBeLessThan(65_536 + 64);
});

test("at most 128 pending requests; the 129th is refused and all pending are refused on exit", async () => {
  const { child } = await run({ mode: "ready-only" });
  await within(child.ready, 10_000, "ready");
  const pending = Array.from({ length: 128 }, () => child.request("probe", {}).then(() => "ok", (error: Error) => error.message));
  await expect(child.request("probe", {})).rejects.toThrow("queue is full");
  child.kill();
  const results = await within(Promise.all(pending), 10_000, "pending refusal");
  expect(results.every((message) => message.startsWith("Canvas child exited"))).toBe(true);
  await within(child.settled, 10_000, "settled");
  await expect(child.request("probe", {})).rejects.toThrow("not running");
});

// The decode gate is REAL filesystem I/O (a named pipe), not a module mock: the copied child's own readFile/unlink run.
test.skipIf(process.platform === "win32")("exited alone does not prove an accepted blob decode finished: settled waits for it", async () => {
  const fake = await makeFakeHost({ mode: "blob-then-exit", lifeMs: 15_000 });
  const blobDir = await mkdtemp(join(tmpdir(), "exec-studio-fake-blobs-"));
  const gated = createGatedBlob(blobDir, "gated-blob", JSON.stringify({ k: "v" }));
  const child = startChild(blobDir, fake.dir);
  cleanups.push(async () => {                                        // runs even when an assertion failed
    await gated.dispose();                                           // 1. release the owned writer so the decode can finish
    try { child.kill(); } catch { /* gone */ }
    await within(child.exited, 10_000, "fake child exit");
    await within(child.settled, 10_000, "accepted decode settled");   // 2. every accepted decode settles
    await fake.remove();                                             // 3. only then remove files
    await rm(blobDir, { recursive: true, force: true });
  });
  await within(child.exited, 10_000, "physical exit");
  const early = await Promise.race([child.settled.then(() => "settled"), sleep(300).then(() => "pending")]);
  expect(early).toBe("pending");                                    // exit happened; the decode owner is still alive
  expect(existsSync(gated.path)).toBe(true);                        // file I/O is still outstanding: deleting a root now would be wrong
  await gated.release();
  await within(child.settled, 10_000, "settled after the decode");
  expect(existsSync(gated.path)).toBe(false);                       // unlink completed inside the accepted decode
  expect(event(child, "blob")?.data).toEqual({ k: "v" });
});

test("a missing absolute host directory is a spawn failure: ready is refused, exited and settled resolve, nothing hangs", async () => {
  const blobDir = await mkdtemp(join(tmpdir(), "exec-studio-fake-blobs-"));
  const child = startChild(blobDir, join(blobDir, "no-such-host-directory"));   // the cwd does not exist: spawn ENOENT
  cleanups.push(async () => { await within(child.settled, 10_000, "settled"); await rm(blobDir, { recursive: true, force: true }); });
  // The spawn error is a NATIVE Node error from another realm: assert its shape, never `instanceof Error`.
  const failure = await within(child.ready, 10_000, "ready").then(() => undefined, (error: unknown) => error as { code?: string; syscall?: string; message?: string });
  expect(failure).toBeDefined();
  expect(failure?.code).toBe("ENOENT");
  expect(String(failure?.syscall)).toMatch(/^spawn/);
  expect(String(failure?.message)).toContain("ENOENT");
  expect(await within(child.exited, 10_000, "exit")).toBeNull();
  await expect(child.request("probe", {})).rejects.toThrow("not running");
});

test("VM-safe start: an explicit absolute directory never needs the Studio-relative URL; a relative directory is refused", async () => {
  const { child } = await run({ mode: "ready-only" });                      // run() passes an absolute owned directory
  await within(child.ready, 10_000, "ready");                               // real child startup inside the VM pool
  expect(() => startChild(tmpdir(), "relative/host")).toThrow("absolute");
});
