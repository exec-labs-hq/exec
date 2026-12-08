import { execFile as callback } from 'node:child_process';
import { chmod, copyFile, mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(callback);
export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const mediaSource = path.join(root, 'apps/desktop/native/exec-media');
export const FRAMEWORKS = Object.freeze([
  'AVFoundation', 'CoreMedia', 'CoreVideo', 'CoreImage',
  'VideoToolbox', 'WebKit', 'AppKit', 'Accelerate',
]);
// The helper must stay under the package size budget. These two flags took about 34 KB off the x86_64
// build, which links more code than arm64. The helper never inspects types at runtime, so it does not
// need reflection metadata, and its exclusivity rules are enforced at compile time.
export const SIZE_FLAGS = Object.freeze(['-Xfrontend', '-disable-reflection-metadata', '-enforce-exclusivity=unchecked']);
export const SWIFTC_TIMEOUT_MS = 240_000;
export const STRIP_TIMEOUT_MS = 30_000;
export const CODESIGN_TIMEOUT_MS = 60_000;
export const EXEC_MEDIA_BUILD_TIMEOUT_MS = SWIFTC_TIMEOUT_MS + STRIP_TIMEOUT_MS + CODESIGN_TIMEOUT_MS;

export function parseArguments(args) {
  const options = { architecture: process.arch === 'arm64' ? 'arm64' : 'x86_64', development: false };
  for (let index = 0; index < args.length; index += 1) {
    const flag = args[index];
    if (flag === '--development') { options.development = true; continue; }
    const key = { '--output': 'output', '--architecture': 'architecture', '--identity': 'identity' }[flag];
    if (!key || !args[index + 1] || args[index + 1].startsWith('--')) throw new Error(`Invalid option ${flag}`);
    options[key] = args[++index];
  }
  if (!options.output || !['arm64', 'x86_64'].includes(options.architecture)) {
    throw new Error('Specify --output <exec-media.app> and a supported architecture.');
  }
  if (path.extname(options.output) !== '.app') throw new Error('Output must be an .app bundle.');
  if (!options.development && (!options.identity || options.identity === '-')) {
    throw new Error('Release builds require a signing identity. Use --development for compile-only proof.');
  }
  options.output = path.resolve(options.output);
  return options;
}

export async function prepareMediaBundle(output) {
  const contents = path.join(output, 'Contents');
  const macos = path.join(contents, 'MacOS');
  const resources = path.join(contents, 'Resources');
  const watermark = 'exec-export-watermark.png';
  await Promise.all([macos, resources].map((dir) => mkdir(dir, { recursive: true, mode: 0o755 })));
  await Promise.all([
    copyFile(path.join(mediaSource, 'Info.plist'), path.join(contents, 'Info.plist')),
    copyFile(path.join(mediaSource, 'Resources', watermark), path.join(resources, watermark)),
  ]);
  return macos;
}

export async function build(options, { signal } = {}) {
  const moduleCache = await mkdtemp(path.join(os.tmpdir(), 'exec-media-module-cache-'));
  try {
    signal?.throwIfAborted();
    const macos = await prepareMediaBundle(options.output);
    const files = (await readdir(path.join(mediaSource, 'Sources')))
      .filter((file) => file.endsWith('.swift'))
      .sort()
      .map((file) => path.join(mediaSource, 'Sources', file));
    const executable = path.join(macos, 'exec-media');
    const frameworkArgs = FRAMEWORKS.flatMap((name) => ['-framework', name]);
    await run('/usr/bin/xcrun', [
      'swiftc', '-swift-version', '5', '-warnings-as-errors', '-Osize', '-whole-module-optimization',
      '-Xlinker', '-dead_strip', '-Xlinker', '-dead_strip_dylibs', ...SIZE_FLAGS,
      '-module-cache-path', moduleCache,
      '-target', `${options.architecture}-apple-macosx12.0`,
      ...files, ...frameworkArgs, '-o', executable,
    ], { cwd: root, timeout: SWIFTC_TIMEOUT_MS, maxBuffer: 2 * 1024 * 1024, signal });
    await run('/usr/bin/strip', ['-x', executable], { timeout: STRIP_TIMEOUT_MS, maxBuffer: 1024 * 1024, signal });
    await chmod(executable, 0o755);
    await run('/usr/bin/codesign', [
      '--force', '--sign', options.identity ?? '-',
      '--identifier', 'com.exec.app.exec-media',
      ...(options.development ? [] : ['--options', 'runtime', '--timestamp']),
      options.output,
    ], { timeout: CODESIGN_TIMEOUT_MS, maxBuffer: 1024 * 1024, signal });
    console.log(options.development ? 'Development media helper built.' : 'Signed media helper built.');
  } finally {
    await rm(moduleCache, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const controller = new AbortController();
  const abortOnSignal = (sig) => controller.abort(new Error(`Interrupted by ${sig}`));
  process.on('SIGTERM', abortOnSignal);
  process.on('SIGINT', abortOnSignal);
  try { await build(parseArguments(process.argv.slice(2)), { signal: controller.signal }); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
  finally {
    process.off('SIGTERM', abortOnSignal);
    process.off('SIGINT', abortOnSignal);
  }
}
