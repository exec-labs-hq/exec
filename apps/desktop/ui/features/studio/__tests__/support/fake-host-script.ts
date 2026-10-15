// Disposable FAKE host for adversarial child/owner self-tests: a tiny node script written to an owned temp directory.
// It speaks just enough NDJSON to drive the adapted copied child; it is NOT a Host reimplementation and is never used
// for behavioral Studio assertions. Every script self-exits after `lifeMs` (default 20 s) and when stdin ends.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface FakeHostConfig {
  mode: "ready-only" | "events" | "frame-at-limit" | "frame-over" | "partial-over" | "multibyte-over" | "multibyte-under"
    | "blob-then-exit" | "split-multibyte" | "split-multibyte-4" | "ends-mid-record" | "bad-json-on-request" | "blob-missing-on-request" | "stderr-on-request" | "ignore-shutdown";
  respond?: boolean;        // answer project.create/project.open (and any req) with a fixed OK record
  lifeMs?: number;
  update?: string;          // base64 `update` returned by project.open
}
const SCRIPT = String.raw`
import { readFileSync } from "node:fs";
const cfg = JSON.parse(readFileSync(new URL("./mode.json", import.meta.url), "utf8"));
const LIMIT = 2 * 1024 * 1024;
const out = (data) => new Promise((resolve) => process.stdout.write(data, resolve));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const frame = (name, data) => JSON.stringify({ t: "evt", name, data });
const FIXED = Buffer.byteLength(frame("big", { pad: "" }));
setTimeout(() => process.exit(0), cfg.lifeMs ?? 20000);
process.stdin.on("end", () => process.exit(0));
const value = (line) => line.op === "project.open"
  ? { projectId: "cp_fake", title: "Canvas", update: cfg.update ?? "",
      history: { revision: 0, canUndo: false, canRedo: false, undoLabel: null, redoLabel: null },
      conflict: { externalChangedFiles: [], mergeConflicts: [] } }
  : line.op === "project.create" ? { projectId: "cp_fake", slug: "canvas" } : {};
let input = "";
let first = true;
process.stdin.on("data", async (chunk) => {
  input += chunk;
  for (let at; (at = input.indexOf("\n")) >= 0; ) {
    const line = JSON.parse(input.slice(0, at));
    input = input.slice(at + 1);
    if (line.t === "shutdown") { if (cfg.mode !== "ignore-shutdown") process.exit(0); continue; }
    if (line.t !== "req") continue;
    if (first && cfg.mode === "bad-json-on-request") { first = false; await out("not json\n"); continue; }
    if (first && cfg.mode === "blob-missing-on-request") { first = false; await out(frame("blob", { file: "missing-blob" }) + "\n"); continue; }
    if (first && cfg.mode === "ends-mid-record") { first = false; await out('{"t":"evt","name":"half"'); process.exit(0); }
    if (first && cfg.mode === "stderr-on-request") {
      first = false;
      // Exiting with the pipe still holding unread bytes loses them under load; wait for the write to flush first.
      await new Promise((resolve) => process.stderr.write("x".repeat(200 * 1024) + "END-STDERR", resolve));
      process.exit(3);
    }
    if (cfg.respond) await out(JSON.stringify({ t: "res", id: line.id, ok: true, value: value(line) }) + "\n");
  }
});
await out('{"t":"ready","v":1,"engine":"fake","pid":1}\n');
if (cfg.mode === "events") {
  let all = "";
  for (let n = 0; n <= 4096; n++) all += frame(n === 4096 ? "end" : "e", { n }) + "\n";
  await out(all);
} else if (cfg.mode === "frame-at-limit") {
  const text = frame("big", { pad: "a".repeat(LIMIT - 1 - FIXED) });   // text bytes LIMIT-1; record bytes (with newline) = LIMIT
  await out(text); await sleep(300); await out("\n" + frame("end", {}) + "\n");
} else if (cfg.mode === "frame-over") {
  await out("x".repeat(LIMIT) + "\n");                                 // record bytes LIMIT+1, invalid JSON: must die BEFORE parse
} else if (cfg.mode === "partial-over") {
  await out("y".repeat(LIMIT));                                        // partial bytes LIMIT, no newline: must die BEFORE retention
} else if (cfg.mode === "multibyte-over") {
  await out("\u20ac".repeat(Math.ceil(LIMIT / 3)) + "\n");             // < LIMIT characters but >= LIMIT bytes, invalid JSON
} else if (cfg.mode === "multibyte-under") {
  const head = '{"t":"evt","name":"mb","data":{"s":"', tail = '"}}';
  const k = Math.floor((LIMIT - 1 - Buffer.byteLength(head + tail)) / 3);
  await out(head + "\u20ac".repeat(k) + tail + "\n" + frame("end", {}) + "\n");
} else if (cfg.mode === "split-multibyte") {
  const line = Buffer.from(frame("mb", { s: "\u20ac" }) + "\n");
  const cut = line.indexOf(0xe2) + 1;                                   // the euro is E2 82 AC: split after its FIRST byte
  await out(line.subarray(0, cut)); await sleep(150); await out(line.subarray(cut));
  await out(frame("end", {}) + "\n");
} else if (cfg.mode === "split-multibyte-4") {
  const line = Buffer.from(frame("mb4", { s: "\u{1F600}" }) + "\n");      // F0 9F 98 80, split 1 + 2 + 1 bytes
  const at = line.indexOf(0xf0);
  await out(line.subarray(0, at + 1)); await sleep(100);
  await out(line.subarray(at + 1, at + 3)); await sleep(100);
  await out(line.subarray(at + 3));
  await out(frame("end", {}) + "\n");
} else if (cfg.mode === "blob-then-exit") {
  await out(frame("blob", { file: "gated-blob" }) + "\n");
  process.exit(0);
}
`;

export async function makeFakeHost(config: FakeHostConfig): Promise<{ dir: string; remove(): Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), "exec-studio-fake-host-"));
  try {
    await writeFile(join(dir, "host.mjs"), SCRIPT);
    await writeFile(join(dir, "mode.json"), JSON.stringify(config));
  } catch (error) { await rm(dir, { recursive: true, force: true }); throw error; }
  return { dir, remove: () => rm(dir, { recursive: true, force: true }) };
}
