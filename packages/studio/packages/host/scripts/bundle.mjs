import { build } from "esbuild";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, isAbsolute, join } from "node:path";
import { studioNodeBundle } from "../../../scripts/studio-node-bundle.mjs";
const root = fileURLToPath(new URL("../../../", import.meta.url));
const args = process.argv.slice(2);
if (
  args.length !== 0 &&
  (args.length !== 2 || args[0] !== "--out-dir" || !isAbsolute(args[1]))
) {
  throw new Error("Usage: bundle.mjs [--out-dir <absolute directory>]");
}
const output = args.length === 0 ? join(root, "dist") : args[1];
const tsconfig = join(root, "tsconfig.base.json");
await mkdir(output, { recursive: true });
await Promise.all(
  ["host.mjs", "realm.js", "package.json", "fonts", "node_modules"].map((entry) =>
    rm(join(output, entry), { recursive: true, force: true }),
  ),
);
const worker = await build({
  entryPoints: [join(root, "packages/tools/src/realm-worker.ts")],
  bundle: true,
  minify: true,
  write: false,
  platform: "node",
  format: "cjs",
  target: "node20",
  logLevel: "warning",
});
await build({
  ...studioNodeBundle(root),
  entryPoints: [join(root, "packages/host/src/main.ts")],
  outfile: join(output, "host.mjs"),
  minify: true,
  define: { __STUDIO_REALM_WORKER__: JSON.stringify(worker.outputFiles[0].text) },
});
await build({
  entryPoints: [join(root, "packages/tools/src/realm-entry.ts")],
  outfile: join(output, "realm.js"),
  bundle: true,
  minify: true,
  platform: "browser",
  format: "iife",
  globalName: "StudioRealm",
  target: "es2022",
  tsconfig,
  logLevel: "warning",
  loader: { ".md": "text" },
});
const canvasKitDir = dirname(
  fileURLToPath(import.meta.resolve("canvaskit-wasm/package.json")),
);
const canvasKitOut = join(output, "node_modules/canvaskit-wasm");
await mkdir(join(canvasKitOut, "bin/full"), { recursive: true });
for (const relative of [
  "package.json",
  "LICENSE",
  "bin/full/canvaskit.js",
  "bin/full/canvaskit.wasm",
]) {
  await cp(join(canvasKitDir, relative), join(canvasKitOut, relative));
}
await cp(join(root, "packages/core/assets"), join(output, "fonts"), {
  recursive: true,
});
await writeFile(
  join(output, "package.json"),
  JSON.stringify({ type: "module" }),
);
const wasm = await readFile(
  join(output, "node_modules/canvaskit-wasm/bin/full/canvaskit.wasm"),
);
if (wasm.length < 1024) throw new Error("CanvasKit WASM was not staged");
