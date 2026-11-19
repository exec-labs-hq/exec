import { execFile as callback } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(callback);

// Valid 1x1 RGBA PNG generated statically so sterile package smoke needs no external tools.
const MINIMAL_1X1_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ZkAAAAASUVORK5CYII=',
  'base64',
);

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
  const helper = path.join(contents, 'Resources/exec-media.app');
  return {
    helper,
    binary: path.join(helper, 'Contents/MacOS/exec-media'),
    plist: path.join(helper, 'Contents/Info.plist'),
    daemon: path.join(contents, 'MacOS/execd'),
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

export async function verifyMediaHelperMetadata(plistPath) {
  const { stdout: plistText } = await run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', plistPath], { timeout: 5_000 });
  const plist = JSON.parse(plistText);
  if (
    plist.CFBundleIdentifier !== 'com.exec.app.exec-media'
    || plist.CFBundleExecutable !== 'exec-media'
    || plist.LSUIElement !== true
    || plist.LSMinimumSystemVersion !== '12.0'
  ) {
    throw new Error('Media helper bundle metadata does not match its contract.');
  }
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
  for (const item of [paths.helper, paths.binary, paths.plist, paths.daemon]) {
    const metadata = await lstat(item);
    if (metadata.isSymbolicLink()) throw new Error('Media package paths must not be symlinks.');
  }
  await verifyMediaHelperMetadata(paths.plist);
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
