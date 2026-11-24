import { cp, lstat, mkdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
export const coreRoot = path.resolve(scriptDir, '..');

export const CJS_REQUIRE_BANNER = [
  "import { createRequire as __execCoreCreateRequire } from 'node:module';",
  'const require = __execCoreCreateRequire(import.meta.url);',
].join('\n');

export const OPTIONAL_NATIVE_EXTERNALS = Object.freeze([
  'bufferutil',
  'utf-8-validate',
  'fsevents',
]);

export const CORE_BUNDLE_ENTRYPOINTS = Object.freeze([
  Object.freeze({
    entry: 'src/harness-host/main.ts',
    outfile: 'harness-host/main.js',
    withRequireBanner: true,
  }),
  Object.freeze({
    entry: 'src/voice-input/main.ts',
    outfile: 'voice-input/main.js',
    withRequireBanner: true,
  }),
  Object.freeze({
    entry: 'src/harness-host/mcp/checkExecUiCli.ts',
    outfile: 'harness-host/mcp/checkExecUiCli.js',
    withRequireBanner: false,
  }),
  Object.freeze({
    entry: 'src/harness-host/packs/pi/mcp/extension.ts',
    outfile: 'harness-host/packs/pi/mcp/extension.js',
    withRequireBanner: false,
  }),
]);

const REQUIRE_DECLARATION_PATTERN = /\b(?:const|let|var|function)\s+require\b/g;

export function parseBundleArguments(argv, root = coreRoot) {
  let outDir = path.join(root, 'dist');
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--outDir' || arg === '--out-dir') {
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) {
        throw new Error(`${arg} requires a target directory path.`);
      }
      outDir = path.resolve(root, value);
      index += 1;
      continue;
    }
    if (arg.startsWith('--outDir=') || arg.startsWith('--out-dir=')) {
      const value = arg.slice(arg.indexOf('=') + 1).trim();
      if (!value) throw new Error(`${arg} requires a non-empty directory path.`);
      outDir = path.resolve(root, value);
      continue;
    }
    throw new Error(`Unknown bundle argument: ${arg}`);
  }
  assertSafeOutputDirectory(outDir, root);
  return { outDir };
}

function assertSafeOutputDirectory(outDir, root) {
  const resolvedRoot = path.resolve(root);
  const resolvedDist = path.join(resolvedRoot, 'dist');
  const outsideRoot = !outDir.startsWith(`${resolvedRoot}${path.sep}`);
  const insideDist = outDir === resolvedDist || outDir.startsWith(`${resolvedDist}${path.sep}`);
  if (
    outDir === resolvedRoot ||
    outDir === path.parse(outDir).root ||
    resolvedRoot.startsWith(`${outDir}${path.sep}`) ||
    (!outsideRoot && !insideDist)
  ) {
    throw new Error(`Refusing unsafe bundle outDir: ${outDir}`);
  }
}

export async function verifyBundledCoreOutputs(outDir) {
  for (const spec of CORE_BUNDLE_ENTRYPOINTS) {
    const filePath = path.join(outDir, spec.outfile);
    const contents = await readFile(filePath, 'utf8');
    const requireDeclarations = contents.match(REQUIRE_DECLARATION_PATTERN) ?? [];

    if (spec.withRequireBanner) {
      if (!contents.startsWith(CJS_REQUIRE_BANNER)) {
        throw new Error(`Expected CJS require banner at top of ${spec.outfile}`);
      }
      if (requireDeclarations.length !== 1) {
        throw new Error(
          `Expected exactly 1 require declaration in ${spec.outfile}, found ${requireDeclarations.length}`,
        );
      }
    } else {
      if (contents.includes('__require(')) {
        throw new Error(`Unexpected CJS __require helper in bannerless bundle ${spec.outfile}`);
      }
      if (requireDeclarations.length > 0 || /(?<![.$\w])require\s*=(?!=)/.test(contents)) {
        throw new Error(
          `Unexpected require binding in bannerless bundle ${spec.outfile} (breaks jiti/ESM loaders)`,
        );
      }
    }
  }
  const wakeModel = await lstat(path.join(outDir, 'voice-input/hey_exec.onnx')).catch(() => null);
  if (!wakeModel?.isFile()) {
    throw new Error('Expected bundled voice-input/hey_exec.onnx asset');
  }
}

export async function bundleCore({ root = coreRoot, outDir = path.join(root, 'dist') } = {}) {
  const resolvedOutDir = path.resolve(root, outDir);
  assertSafeOutputDirectory(resolvedOutDir, root);
  await rm(resolvedOutDir, { recursive: true, force: true });
  await mkdir(resolvedOutDir, { recursive: true });

  await Promise.all(
    CORE_BUNDLE_ENTRYPOINTS.map((spec) =>
      esbuild.build({
        entryPoints: [path.join(root, spec.entry)],
        outfile: path.join(resolvedOutDir, spec.outfile),
        bundle: true,
        platform: 'node',
        format: 'esm',
        target: 'node22',
        keepNames: true,
        minifySyntax: true,
        legalComments: 'none',
        external: [...OPTIONAL_NATIVE_EXTERNALS],
        ...(spec.withRequireBanner ? { banner: { js: CJS_REQUIRE_BANNER } } : {}),
      }),
    ),
  );
  await cp(
    path.resolve(root, '../engine/wake-up-model/hey_exec.onnx'),
    path.join(resolvedOutDir, 'voice-input/hey_exec.onnx'),
  );

  await verifyBundledCoreOutputs(resolvedOutDir);
  return resolvedOutDir;
}

async function main() {
  const { outDir } = parseBundleArguments(process.argv.slice(2));
  await bundleCore({ outDir });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  });
}
