import { execFile as callback } from 'node:child_process';
import { chmod, copyFile, mkdir, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(callback);
export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const FRAMEWORKS = Object.freeze([
  'AVFoundation', 'CoreMedia', 'CoreVideo', 'CoreImage',
  'VideoToolbox', 'WebKit', 'AppKit', 'Accelerate',
]);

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

export async function build(options) {
  const source = path.join(root, 'apps/desktop/native/exec-media');
  const contents = path.join(options.output, 'Contents');
  const macos = path.join(contents, 'MacOS');
  await mkdir(macos, { recursive: true, mode: 0o755 });
  await copyFile(path.join(source, 'Info.plist'), path.join(contents, 'Info.plist'));
  const files = (await readdir(path.join(source, 'Sources')))
    .filter((file) => file.endsWith('.swift'))
    .sort()
    .map((file) => path.join(source, 'Sources', file));
  const executable = path.join(macos, 'exec-media');
  const frameworkArgs = FRAMEWORKS.flatMap((name) => ['-framework', name]);
  await run('/usr/bin/xcrun', [
    'swiftc', '-swift-version', '5', '-warnings-as-errors', '-Osize', '-whole-module-optimization',
    '-Xlinker', '-dead_strip', '-Xlinker', '-dead_strip_dylibs',
    '-module-cache-path', '/tmp/exec-media-swift-cache',
    '-target', `${options.architecture}-apple-macosx12.0`,
    ...files, ...frameworkArgs, '-o', executable,
  ], { cwd: root, timeout: 120_000, maxBuffer: 2 * 1024 * 1024 });
  await run('/usr/bin/strip', ['-x', executable], { timeout: 30_000, maxBuffer: 1024 * 1024 });
  await chmod(executable, 0o755);
  await run('/usr/bin/codesign', [
    '--force', '--sign', options.identity ?? '-',
    '--identifier', 'com.exec.app.exec-media',
    ...(options.development ? [] : ['--options', 'runtime', '--timestamp']),
    options.output,
  ], { timeout: 60_000, maxBuffer: 1024 * 1024 });
  console.log(options.development ? 'Development media helper built.' : 'Signed media helper built.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await build(parseArguments(process.argv.slice(2))); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
