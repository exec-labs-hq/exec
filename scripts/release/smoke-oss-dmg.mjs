import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { appendFile, copyFile, lstat, mkdir, mkdtemp, open, readFile, readlink, realpath, rename, rm, rmdir } from 'node:fs/promises';
import { request } from 'node:http';
import { createServer } from 'node:net';
import path from 'node:path';

import { verifyPackage as verifyInstalledExec } from '../build/verify-execd-package.mjs';
import { verifyIntelAudio } from './smoke-intel-audio.mjs';
import { describeExit, emergencyStop, lsof, ownedChild, run, startDaemon, stopDaemon, waitFor } from './smoke-oss-process.mjs';

const startupTimeout = 75_000;
const settingsPath = '/v1/orchestration/settings';
const settingsKeys = ['openTabsInBackground', 'delegationEnabled', 'rsiSwarmEnabled'];
let interrupted;

// Leave other listeners in place. Hold ports that are free for the whole test.
async function occupyFixedPorts(listeners) {
  for (const port of [5432, 8080]) {
    const server = createServer((socket) => socket.destroy());
    const occupied = await new Promise((resolve, reject) => {
      server.once('error', (error) => (error.code === 'EADDRINUSE' ? resolve(false) : reject(error)));
      server.listen(port, '127.0.0.1', () => resolve(true));
    });
    if (occupied) listeners.push(server);
  }
}

function checkInterrupted() {
  if (interrupted) throw new Error(`OSS DMG smoke interrupted by ${interrupted}`);
}

async function privateText(file, maxBytes) {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    assert.ok(info.isFile() && info.size > 0 && info.size <= maxBytes
      && info.uid === process.getuid() && !(info.mode & 0o077), 'unexpected private file metadata');
    const bytes = Buffer.alloc(maxBytes + 1);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    assert.ok(bytesRead > 0 && bytesRead <= maxBytes, 'private file exceeds expected size');
    return bytes.subarray(0, bytesRead).toString('utf8').trim();
  } finally {
    await handle.close();
  }
}

function settings(url, { token, payload } = {}) {
  return new Promise((resolve, reject) => {
    const headers = token ? { Authorization: `Bearer ${token}` } : {};
    if (payload) headers['Content-Type'] = 'application/json';
    const call = request(new URL(settingsPath, url), {
      method: payload ? 'PUT' : 'GET', headers, agent: false, signal: AbortSignal.timeout(2_000),
    }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => {
        body += chunk;
        if (body.length > 8_192) {
          reject(new Error('unexpected settings reply size'));
          call.destroy();
        }
      });
      response.on('error', reject);
      response.on('end', () => resolve({ status: response.statusCode, body }));
    });
    call.on('error', reject);
    call.end(payload && JSON.stringify(payload));
  });
}

function checkedSettings(result) {
  assert.equal(result.status, 200, 'authenticated settings request failed');
  const value = JSON.parse(result.body);
  assert.ok(settingsKeys.every((key) => typeof value[key] === 'boolean'), 'unexpected settings body');
  return Object.fromEntries(settingsKeys.map((key) => [key, value[key]]));
}

async function ready(daemon, data, minimumEpoch = 1) {
  return waitFor('authenticated bundled API', startupTimeout, async () => {
    if (daemon.exit) {
      throw new Error(`execd exited during startup (${describeExit(daemon)})`);
    }
    let record;
    let token;
    try {
      record = JSON.parse(await privateText(path.join(data, 'oss-api.endpoint.json'), 1024));
      token = await privateText(path.join(data, 'oss-local.token'), 256);
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
    const port = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})\/?$/.exec(record.url)?.[1];
    assert.ok(Number(port) <= 65_535 && !['8080', '5432'].includes(port), 'expected dynamic loopback API URL');
    assert.ok(Number.isSafeInteger(record.pid) && record.pid > 1
      && Number.isSafeInteger(record.epoch) && /^[0-9a-f]{64}$/.test(token), 'invalid OSS endpoint or token');
    if (record.epoch < minimumEpoch) return null;
    const result = await settings(record.url, { token }).catch(() => null);
    return result?.status === 200 ? { ...record, token, port, saved: checkedSettings(result) } : null;
  }, checkInterrupted);
}

async function checkListeners(daemon, endpoint, data, runtime, socketDirectory) {
  const api = await realpath(path.join(runtime, 'bin/exec-api'));
  const postgres = await realpath(path.join(runtime, 'postgres/bin/postgres'));
  const pidFile = await privateText(path.join(data, 'postgres/data/postmaster.pid'), 4096);
  const [pidLine, directory, , port, socket] = pidFile.split('\n');
  const pgPid = Number(pidLine);
  assert.ok(Number.isSafeInteger(pgPid) && pgPid > 1
    && directory === path.join(data, 'postgres/data') && port === '5432' && socket === socketDirectory,
      'PostgreSQL must be using the isolated cluster and a Unix socket');
  const socketFile = await lstat(path.join(socket, '.s.PGSQL.5432'));
  assert.ok(socketFile.isSocket() && socketFile.uid === process.getuid(), 'missing private PostgreSQL socket');
  assert.ok(await ownedChild(daemon, pgPid, postgres), 'PostgreSQL is not the owned packaged child');
  assert.ok(await ownedChild(daemon, endpoint.pid, api), 'API is not the owned packaged child');
  const listeners = (pid) => lsof(['-a', '-p', String(pid), '-iTCP', '-sTCP:LISTEN', '-Fn']);
  assert.equal(await listeners(pgPid), '', 'private PostgreSQL unexpectedly has a TCP listener');
  const apiNames = (await listeners(endpoint.pid)).split('\n').filter((field) => field.startsWith('n'));
  assert.deepEqual(apiNames, [`n127.0.0.1:${endpoint.port}`], 'API must bind only its advertised loopback port');
}

async function verifyShutdown(data) {
  for (const file of ['oss-api.endpoint.json', 'postgres/data/postmaster.pid']) {
    await assert.rejects(lstat(path.join(data, file)), { code: 'ENOENT' });
  }
  assert.match(await privateText(path.join(data, 'execd-clean-shutdown'), 64), /^exec-clean-v1:[0-9]+$/);
  const dump = await lstat(path.join(data, 'backups/oss-postgres.sql'));
  assert.ok(dump.isFile() && dump.size > 0 && !(dump.mode & 0o077), 'private shutdown backup is missing');
}

async function smoke(root, runtime, executable, daemons, socket) {
  const data = path.join(root, 'data');
  const start = () => {
    const daemon = startDaemon(executable, root, data);
    daemons.push(daemon);
    return daemon;
  };
  const first = start();
  const initial = await ready(first, data);
  await checkListeners(first, initial, data, runtime, socket);
  assert.equal((await settings(initial.url)).status, 401, 'anonymous settings read must fail');

  const changed = { ...initial.saved, openTabsInBackground: !initial.saved.openTabsInBackground };
  const result = await settings(initial.url, { token: initial.token, payload: changed });
  assert.deepEqual(checkedSettings(result), changed, 'updated settings did not stick');

  // Process identity and group ownership were verified before sending any signal.
  const api = await realpath(path.join(runtime, 'bin/exec-api'));
  assert.ok(await ownedChild(first, initial.pid, api), 'could not reverify API identity before crash');
  process.kill(initial.pid, 'SIGKILL');
  const rebound = await ready(first, data, initial.epoch + 1);
  assert.notEqual(rebound.pid, initial.pid, 'supervisor did not replace its API child');
  assert.deepEqual(rebound.saved, changed, 'settings were lost during API recovery');
  await checkListeners(first, rebound, data, runtime, socket);
  await stopDaemon(first, true);
  await verifyShutdown(data);

  const second = start();
  const restarted = await ready(second, data);
  assert.ok(restarted.token !== initial.token, 'a daemon restart must rotate the token');
  assert.equal((await settings(restarted.url, { token: initial.token })).status, 401, 'old token must fail');
  assert.deepEqual(restarted.saved, changed, 'settings were lost after daemon and database restart');
  await checkListeners(second, restarted, data, runtime, socket);
  await stopDaemon(second, true);
  await verifyShutdown(data);

  // Exercise logical recovery using only the dump and the isolated password file.
  await rename(path.join(data, 'postgres/data'), path.join(data, 'postgres/data.before-smoke-restore'));
  const backup = path.join(data, 'backups/oss-postgres.sql');
  await rename(backup, `${backup}.valid`);
  await copyFile(`${backup}.valid`, backup);
  await appendFile(backup, '\nSELECT exec_missing_smoke_restore_probe();\n');
  const failed = start();
  const failure = await waitFor('the malformed restore to fail', startupTimeout, () => failed.exit);
  assert.ok(Number.isInteger(failure.code) && failure.code !== 0, 'malformed restore unexpectedly started');
  await assert.rejects(lstat(path.join(data, 'oss-api.endpoint.json')), { code: 'ENOENT' });
  const marker = path.join(data, 'postgres/restore.pending');
  assert.ok((await lstat(marker)).isFile(), 'a failed restore must remain pending');
  await rename(`${backup}.valid`, backup);
  const third = start();
  const restored = await ready(third, data);
  assert.deepEqual(restored.saved, changed, 'logical PostgreSQL restore lost the saved settings');
  await assert.rejects(lstat(marker), { code: 'ENOENT' });
  await checkListeners(third, restored, data, runtime, socket);
  await stopDaemon(third, true);
  await verifyShutdown(data);
}

async function expectedSocketDirectory(dataRoot) {
  const digest = createHash('sha256').update(dataRoot).digest('hex').slice(0, 12);
  const directory = `exec-pg-${digest}`;
  const { stdout } = await run('/usr/bin/getconf', ['DARWIN_USER_TEMP_DIR']);
  const candidate = path.join(stdout.trim(), directory);
  if (Buffer.byteLength(path.join(candidate, '.s.PGSQL.5432')) < 100) return candidate;
  return path.join('/tmp', directory);
}

async function detach(root, mount) {
  const info = await lstat(mount).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (!info || info.dev === (await lstat(root)).dev) return;
  try {
    await run('/usr/bin/hdiutil', ['detach', mount], 15_000);
  } catch {
    await run('/usr/bin/hdiutil', ['detach', mount, '-force'], 15_000);
  }
}

async function main(argv) {
  const intel = argv.length === 3 && argv[1] === '--intel-silero';
  assert.ok(argv.length === 1 || intel, 'usage: node scripts/release/smoke-oss-dmg.mjs <Exec.dmg> [--intel-silero <model>]');
  if (intel) assert.ok(path.isAbsolute(argv[2]), 'Specify an absolute Silero model path.');
  assert.ok(process.platform === 'darwin' && ['arm64', 'x64'].includes(process.arch) && process.getuid() !== 0,
    'run the OSS DMG smoke as a non-root user on macOS');
  if (intel) assert.equal(process.arch, 'x64', 'Intel audio smoke requires an x64 Node runtime.');
  const dmg = await realpath(argv[0]);
  assert.ok((await lstat(dmg)).isFile(), 'expected a DMG file');
  const root = await realpath(await mkdtemp('/tmp/exec-dmg-smoke-'));
  const mount = path.join(root, 'disk');
  const daemons = [];
  const listeners = [];
  let socket;
  const signal = (name) => { interrupted = name; };
  process.on('SIGINT', signal);
  process.on('SIGTERM', signal);
  try {
    await occupyFixedPorts(listeners);
    for (const name of ['disk', 'Applications', 'home', 'tmp', 'logs']) {
      await mkdir(path.join(root, name), { mode: 0o700 });
    }
    await run('/usr/bin/hdiutil', [
      'attach', dmg, '-readonly', '-nobrowse', '-noautoopen', '-mountpoint', mount,
    ], 60_000);
    checkInterrupted();
    const app = path.join(root, 'Applications/Exec.app');
    assert.ok((await lstat(path.join(mount, 'Exec.app'))).isDirectory(), 'DMG is missing Exec.app');
    assert.equal(await readlink(path.join(mount, 'Applications')), '/Applications', 'invalid Applications shortcut');
    await run('/usr/bin/ditto', [path.join(mount, 'Exec.app'), app], 120_000);
    await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app], 30_000);
    if (process.env.EXEC_REQUIRE_SIGNING === '1') {
      await run('/usr/sbin/spctl', ['--assess', '--type', 'execute', app], 30_000);
    }
    if (intel) {
      await verifyInstalledExec({
        app,
        architecture: 'x86_64',
        signingMode: process.env.EXEC_REQUIRE_SIGNING === '1' ? 'release' : 'local',
      });
      const config = JSON.parse(await readFile(new URL('../../apps/desktop/src-tauri/tauri.conf.json', import.meta.url)));
      await verifyIntelAudio({ app, root, model: argv[2], minimumSystemVersion: config.bundle.macOS.minimumSystemVersion });
      process.stdout.write('Intel package architecture, deployment target, and installed Silero replay passed.\n');
    }
    const runtime = path.join(app, 'Contents/Resources/oss-runtime');
    // Current packages brand the daemon Exec. app-native is the GUI entry point.
    const executable = path.join(app, 'Contents/MacOS/Exec');
    assert.equal(await realpath(executable), executable, 'bundled daemon must be inside the copied app');
    socket = await expectedSocketDirectory(path.join(root, 'data'));
    await smoke(root, runtime, executable, daemons, socket);
    checkInterrupted();
  } finally {
    for (const server of listeners) server.close();
    const cleanupErrors = [];
    for (const daemon of daemons.reverse()) {
      try {
        if (!daemon.exit) await stopDaemon(daemon, false);
      } catch {
        // A hung daemon still needs bounded, group-scoped cleanup.
      }
      try {
        await emergencyStop(daemon);
      } catch (error) {
        cleanupErrors.push(error);
      }
    }
    process.off('SIGINT', signal);
    process.off('SIGTERM', signal);
    await detach(root, mount);
    if (cleanupErrors.length) {
      throw new AggregateError(cleanupErrors, `could not stop all smoke processes under ${root}`);
    }
    if (socket) {
      await rmdir(socket).catch((error) => { if (error.code !== 'ENOENT') throw error; });
    }
    await rm(root, { recursive: true, force: true });
  }
  console.log('OSS DMG backend smoke passed');
}

main(process.argv.slice(2)).catch((error) => {
  console.error(`OSS DMG backend smoke failed: ${error.message}`);
  process.exitCode = 1;
});
