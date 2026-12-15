import { execFile as callback } from 'node:child_process';
import { lstat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { MACOS_DAEMON_FILENAME } from './sign-app-bundle.mjs';

const run = promisify(callback);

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
  const helper = path.join(contents, 'Helpers/exec-notify.app');
  const legacyHelper = path.join(contents, 'Resources/exec-notify.app');
  return {
    helper,
    legacyHelper,
    binary: path.join(helper, 'Contents/MacOS/exec-notify'),
    plist: path.join(helper, 'Contents/Info.plist'),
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

export async function assertLegacyNotifyHelperAbsent(legacyHelperPath) {
  const meta = await lstat(legacyHelperPath).catch((err) => (err.code === 'ENOENT' ? null : Promise.reject(err)));
  if (meta) {
    throw new Error(`Notification helper must not exist under Contents/Resources: ${legacyHelperPath}`);
  }
}

export async function verifyNotifyHelperMetadata(plistPath) {
  const { stdout: plistText } = await run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', plistPath], { timeout: 5000 });
  const plist = JSON.parse(plistText);
  if (
    plist.CFBundleIdentifier !== 'com.exec.app.exec-notify'
    || plist.CFBundleExecutable !== 'exec-notify'
    || plist.LSBackgroundOnly !== true
    || plist.LSUIElement === true
    || plist.LSMinimumSystemVersion !== '12.0'
  ) {
    throw new Error('Notification helper bundle metadata does not match its contract.');
  }
}

export async function verify(options) {
  const paths = packagePaths(options.app);
  await assertLegacyNotifyHelperAbsent(paths.legacyHelper);
  for (const item of [paths.helper, paths.binary, paths.plist, paths.daemon]) {
    const metadata = await lstat(item);
    if (metadata.isSymbolicLink()) throw new Error('Notification package paths must not be symlinks.');
  }
  await verifyNotifyHelperMetadata(paths.plist);
  const { stdout: architectures } = await run('/usr/bin/lipo', ['-archs', paths.binary], { timeout: 5000 });
  if (!architectures.trim().split(/\s+/).includes(options.architecture)) throw new Error('Helper architecture missing.');
  let team;
  for (const [item, identifier] of [[paths.helper, 'com.exec.app.exec-notify'],
    [paths.daemon, 'com.exec.app.execd'], [path.resolve(options.app), 'com.exec.app']]) {
    await run('/usr/bin/codesign', ['--verify', '--strict', '--all-architectures', item], { timeout: 15000 });
    const { stderr } = await run('/usr/bin/codesign', ['--display', '--verbose=4', item], { timeout: 5000 });
    const actual = signingIdentity(stderr, identifier);
    if (team && actual !== team) throw new Error('Console, daemon and helper must share their release signing team.');
    team = actual;
  }
  console.log('Signed notification package verified. OS delivery and activation still require native QA.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await verify(parseArguments(process.argv.slice(2))); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
