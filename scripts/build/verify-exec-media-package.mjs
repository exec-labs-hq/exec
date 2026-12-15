import { execFile as callback } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { MAX_EXEC_MEDIA_LOGICAL_BYTES } from './package-size-delta.mjs';
import { MACOS_DAEMON_FILENAME } from './sign-app-bundle.mjs';

const run = promisify(callback);

// Valid 1x1 RGBA PNG generated statically so sterile package smoke needs no external tools.
const MINIMAL_1X1_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ZkAAAAASUVORK5CYII=',
  'base64',
);
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export const MAX_MEDIA_LOGICAL_BYTES = MAX_EXEC_MEDIA_LOGICAL_BYTES;
export function signingIdentity(output, expectedIdentifier) {
  const identifier = /^Identifier=(.+)$/m.exec(output)?.[1];
  const team = /^TeamIdentifier=([A-Z0-9]{10})$/m.exec(output)?.[1];
  if (identifier !== expectedIdentifier || !team || /Signature=adhoc/.test(output)) {
    throw new Error(`A release signature is required for ${expectedIdentifier}.`);
  }
  return team;
}

export function packagePaths(app) {
  const contents = path.join(path.resolve(app), 'Contents');
  const helper = path.join(contents, 'Helpers/exec-media.app');
  const legacyHelper = path.join(contents, 'Resources/exec-media.app');
  const resources = path.join(helper, 'Contents/Resources');
  return {
    helper,
    legacyHelper,
    binary: path.join(helper, 'Contents/MacOS/exec-media'),
    plist: path.join(helper, 'Contents/Info.plist'),
    resources,
    watermark: path.join(resources, 'exec-export-watermark.png'),
    daemon: path.join(contents, 'MacOS', MACOS_DAEMON_FILENAME),
  };
}

export function parseArguments(args) {
  const options = {};
  for (let index = 0; index < args.length; index += 1) {
    const key = { '--app': 'app', '--architecture': 'architecture' }[args[index]];
    const value = args[++index];
    if (!key || !value || value.startsWith('--')) throw new Error('Specify --app and --architecture.');
    options[key] = value;
  }
  if (!options.app || !['arm64', 'x86_64'].includes(options.architecture)) {
    throw new Error('Specify --app <Exec.app> --architecture <arm64|x86_64>.');
  }
  return options;
}

export async function assertLegacyMediaHelperAbsent(legacyHelperPath) {
  const meta = await lstat(legacyHelperPath).catch((err) => (err.code === 'ENOENT' ? null : Promise.reject(err)));
  if (meta) {
    throw new Error(`Media helper must not exist under Contents/Resources: ${legacyHelperPath}`);
  }
}

export async function verifyMediaHelperMetadata(plistPath) {
  const { stdout: plistText } = await run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', plistPath], { timeout: 5_000 });
  const plist = JSON.parse(plistText);
  if (
    plist.CFBundleIdentifier !== 'com.exec.app.exec-media'
    || plist.CFBundleExecutable !== 'exec-media'
    || plist.LSBackgroundOnly !== true
    || plist.LSUIElement === true
    || plist.LSMinimumSystemVersion !== '12.0'
  ) {
    throw new Error('Media helper bundle metadata does not match its contract.');
  }
}

function assertValidWatermarkPng(bytes) {
  if (
    bytes.length < 45
    || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)
    || bytes.subarray(12, 16).toString('ascii') !== 'IHDR'
    || bytes.readUInt32BE(16) === 0
    || bytes.readUInt32BE(20) === 0
    || bytes.subarray(bytes.length - 8, bytes.length - 4).toString('ascii') !== 'IEND'
  ) {
    throw new Error('Packaged exec-export-watermark.png is missing or corrupted.');
  }
}

export async function verifyMediaHelperResources(helperPath, maxLogicalBytes = MAX_MEDIA_LOGICAL_BYTES) {
  let logicalBytes = 0;
  async function walk(target) {
    const meta = await lstat(target);
    if (meta.isSymbolicLink()) throw new Error('Media package paths must not be symlinks.');
    if (meta.isDirectory()) {
      for (const entry of await readdir(target)) await walk(path.join(target, entry));
    } else if (meta.isFile()) {
      logicalBytes += meta.size;
    } else {
      throw new Error(`Unexpected file type inside exec-media.app: ${target}`);
    }
  }
  const rootMeta = await lstat(helperPath);
  if (rootMeta.isSymbolicLink() || !rootMeta.isDirectory()) {
    throw new Error('Media helper bundle must be an ordinary directory.');
  }
  await walk(helperPath);
  const binaryPath = path.join(helperPath, 'Contents/MacOS/exec-media');
  const resourcesPath = path.join(helperPath, 'Contents/Resources');
  const watermarkPath = path.join(resourcesPath, 'exec-export-watermark.png');
  const [binaryMeta, resourcesMeta, watermarkMeta, resourceNames] = await Promise.all([
    lstat(binaryPath),
    lstat(resourcesPath),
    lstat(watermarkPath),
    readdir(resourcesPath),
  ]);
  if (!binaryMeta.isFile() || binaryMeta.size <= 0 || binaryMeta.size > maxLogicalBytes) {
    throw new Error(`Media helper binary size ${binaryMeta.size} violated budget (${maxLogicalBytes}).`);
  }
  if (!resourcesMeta.isDirectory() || resourceNames.length !== 1 || resourceNames[0] !== 'exec-export-watermark.png') {
    throw new Error('Media helper Contents/Resources must contain only exec-export-watermark.png.');
  }
  if (!watermarkMeta.isFile() || watermarkMeta.size <= 0) {
    throw new Error('Packaged exec-export-watermark.png must be a non-empty regular file.');
  }
  const watermarkBytes = await readFile(watermarkPath);
  assertValidWatermarkPng(watermarkBytes);
  if (logicalBytes > maxLogicalBytes) {
    throw new Error(`Media helper logical size ${logicalBytes} exceeded budget (${maxLogicalBytes}).`);
  }
  return { logicalBytes, binaryBytes: binaryMeta.size, watermarkBytes: watermarkBytes.length };
}

export async function verifyPackagedExecMediaProbe(mediaBinary, timeoutMs = 15_000) {
  const sterileDir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'exec-media-pkg-smoke-')));
  const rootsDir = path.join(sterileDir, 'roots');
  const jobDir = path.join(sterileDir, 'job');
  const fixturePath = path.join(rootsDir, 'smoke.png');
  const requestPath = path.join(jobDir, 'request.json');
  const resultPath = path.join(jobDir, 'result.json');
  try {
    await Promise.all([
      mkdir(rootsDir, { recursive: true, mode: 0o700 }),
      mkdir(jobDir, { recursive: true, mode: 0o700 }),
    ]);
    await writeFile(fixturePath, MINIMAL_1X1_PNG);
    await writeFile(
      requestPath,
      JSON.stringify({ v: 1, roots: [rootsDir], jobDir, path: fixturePath }),
      { mode: 0o600 },
    );
    await run(
      mediaBinary,
      ['probe', '--request', requestPath, '--result', resultPath],
      {
        cwd: sterileDir,
        env: { HOME: sterileDir, TMPDIR: jobDir, PATH: '/usr/bin:/bin' },
        timeout: timeoutMs,
        maxBuffer: 256 * 1024,
      },
    );
    const result = JSON.parse(await readFile(resultPath, 'utf8'));
    if (
      result.ok !== true
      || result.kind !== 'image'
      || result.width !== 1
      || result.height !== 1
      || result.durationMs !== 0
      || result.hasAudio !== false
    ) {
      throw new Error(`Unexpected packaged exec-media probe result: ${JSON.stringify(result)}`);
    }
    return result;
  } finally {
    await rm(sterileDir, { recursive: true, force: true });
  }
}

export async function verify(options) {
  const paths = packagePaths(options.app);
  await assertLegacyMediaHelperAbsent(paths.legacyHelper);
  for (const item of [paths.helper, paths.binary, paths.plist, paths.resources, paths.watermark, paths.daemon]) {
    const metadata = await lstat(item);
    if (metadata.isSymbolicLink()) throw new Error('Media package paths must not be symlinks.');
  }
  await verifyMediaHelperMetadata(paths.plist);
  await verifyMediaHelperResources(paths.helper);
  const { stdout: architectures } = await run('/usr/bin/lipo', ['-archs', paths.binary], { timeout: 5_000 });
  if (!architectures.trim().split(/\s+/).includes(options.architecture)) throw new Error('Helper architecture missing.');
  let team;
  for (const [item, identifier] of [
    [paths.helper, 'com.exec.app.exec-media'],
    [paths.daemon, 'com.exec.app.execd'],
    [path.resolve(options.app), 'com.exec.app'],
  ]) {
    await run('/usr/bin/codesign', ['--verify', '--strict', '--all-architectures', item], { timeout: 15_000 });
    const { stderr } = await run('/usr/bin/codesign', ['--display', '--verbose=4', item], { timeout: 5_000 });
    const actual = signingIdentity(stderr, identifier);
    if (team && actual !== team) throw new Error('Console, daemon and helper must share their release signing team.');
    team = actual;
  }
  await verifyPackagedExecMediaProbe(paths.binary);
  console.log('Signed media helper package and sterile probe verified.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await verify(parseArguments(process.argv.slice(2))); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
