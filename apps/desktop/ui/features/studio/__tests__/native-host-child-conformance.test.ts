// Provenance and boundary guard. The Desktop child copy is NOT byte-identical to the Studio original; it equals the original
// plus exactly the declared hunks in support/native-host-child-hunks.ts. A Studio change to child.ts fails (1)/(2) and forces a
// deliberate recopy. Studio files are read as TEXT only (no TypeScript import of Studio host code).
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { HUNKS } from "./support/native-host-child-hunks.js";
import { scanSource } from "./support/forbidden-source-scan.js";

// Vitest's VM import URL is not a filesystem URL, so paths derive from the OWNED Desktop execution cwd (apps/desktop, the
// Vitest root) plus fixed relative paths; each expected source path is asserted to exist (no authority from import.meta.url).
const desktop = process.cwd();
const tests = join(desktop, "ui/features/studio/__tests__");
const upstreamPath = join(desktop, "../../packages/studio/packages/host/tests/child.ts");
for (const owned of [tests, join(tests, "support/native-host-child.ts"), upstreamPath])
  if (!existsSync(owned)) throw new Error(`Run from apps/desktop: expected owned source path is missing: ${owned}`);
const upstream = readFileSync(upstreamPath, "utf8");
const copy = readFileSync(join(tests, "support/native-host-child.ts"), "utf8");

test("every declared hunk's before-text occurs exactly once in the untouched Studio original", () => {
  for (const hunk of HUNKS) expect(upstream.split(hunk.before).length - 1, hunk.name).toBe(1);
});

test("the Desktop child copy is the Studio original plus exactly the declared hunks (no byte-parity claim)", () => {
  let expected = upstream;
  for (const hunk of HUNKS) expected = expected.replace(hunk.before, () => hunk.after);
  expect(copy).toBe(expected);
  expect(copy).not.toBe(upstream);
});

test("the declared helper bounds are the recorded contract values", () => {
  expect(copy).toContain("const RECORD_LIMIT = 2 * 1024 * 1024;");
  expect(copy).toContain("const PENDING_LIMIT = 128;");
  expect(copy).toContain("events.length > 4096");
  expect(copy).toContain("(errors + chunk).slice(-65536)");            // upstream stderr tail, unchanged
  expect(copy).not.toContain(".length > 4 * 1024 * 1024");             // no character-count byte limit
  expect(copy).not.toContain("buffer += chunk;");                      // decoded through the StringDecoder instead
  const guard = copy.indexOf("partialBytes + 1 > RECORD_LIMIT");
  const decode = copy.indexOf("buffer += decoder.write(chunk);");
  expect(guard).toBeGreaterThan(0);
  expect(decode).toBeGreaterThan(guard);                               // raw-byte guard runs BEFORE decoding
  expect(copy).toContain("new StringDecoder(\"utf8\")");
  expect(copy).toContain("decoder.end()");
});

test("VM-safe path adaptation: the Studio-relative URL is lazy, an explicit absolute directory is the cwd, nothing replaces URL", () => {
  expect(copy).not.toMatch(/^const studio = /m);                        // no module-load URL resolution
  expect(copy).toContain("const studioRoot = () => fileURLToPath(new URL(\"../../../\", import.meta.url));");
  expect(copy).toContain("cwd: studioDirectory,");                      // explicit validated directory is the child's cwd
  expect(copy).toContain("cwd: studioRoot(),");                          // only the unused bundleHost path uses the URL
  expect(copy).toContain("if (!isAbsolute(studioDirectory))");
  expect(copy).toContain("globalThis.process.execPath,");                // executable unchanged
  expect(copy).not.toMatch(/globalThis\.URL\s*=|vi\.stubGlobal\("URL"/);
});

// ---- the scanner works on the syntax tree: real imports/calls are caught, string/comment text is data ----
const to = "../".repeat(6);
test.each([
  ["static import of Host source", `import { HostRuntime as R } from "${to}packages/studio/packages/host/src";`, 2],
  ["alias into Host tests", `import { x } from "#host-tests/fixtures";`, 1],
  ["Studio package import", `import { x } from "@exec-studio/tools";`, 1],
  ["re-export from Host", `export { x } from "${to}packages/studio/packages/project/src";`, 1],
  ["dynamic import of Host", `async function f() { return import("@exec-studio/host"); }`, 1],
  ["dynamic import with a computed specifier", `async function f(s: string) { return import(s); }`, 1],
  ["require of Host", `const x = require("${to}packages/studio/packages/host/src");`, 1],
  ["relative bundleHost call", `async function f() { await bundleHost("/tmp/x"); }`, 1],
  ["bundleHost method call", `async function f(o: any) { await o.bundleHost(); }`, 1],
  ["Host runtime identifier use", `const r = new HostRuntime({});`, 1],
  ["host fixture identifier use", `async function f() { return hostFixture(); }`, 1],
  ["absolute user path literal", `const q = "${"/Us" + "ers"}/x";`, 1],         // assembled so this file holds no such literal itself
])("scanner catches %s", (_name, code, minimum) => {
  expect(scanSource("control.ts", code).length).toBeGreaterThanOrEqual(minimum);
});

test("scanner treats literal strings, template data and comments as data, not Host use", () => {
  const code = [
    `// import { x } from "@exec-studio/host"; bundleHost(dir); new HostRuntime();`,
    "const hunk = `import { x } from \"@exec-studio/host\";\\n  await bundleHost(dir);\\n  new HostRuntime({});`;",
    `const text = "import(\\"@exec-studio/host\\") and hostFixture and bundleHost(dir)";`,
    `/* require("packages/studio/packages/host/src") */ import { a } from "node:fs"; export const b = a;`,
  ].join("\n");
  expect(scanSource("data.ts", code)).toEqual([]);
});

test("no Desktop test file (hunks and scanner included) imports or calls Host/project/tools, host fixtures, bundleHost or a user path", () => {
  const offenders: string[] = [];
  let scanned = 0;
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) { walk(path); continue; }
      if (!/\.(ts|tsx)$/.test(entry.name)) continue;
      if (entry.name === "native-host-child.ts") continue;               // the accepted copied child (declares bundleHost), only explicit exclusion
      scanned++;
      offenders.push(...scanSource(path, readFileSync(path, "utf8")));
    }
  };
  walk(tests);
  expect(scanned).toBeGreaterThan(10);                                    // the hunks, helper, scanner and every migrated test are included
  expect(offenders).toEqual([]);
});
