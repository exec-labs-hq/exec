import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { mkdtemp, mkdir, rm, realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createQaBundleRegistration, LSREGISTER, validateQaBundleInfo, validateQaRoute } from './release-qa-bundle.mjs';
import { createQaChildOwner } from './release-qa-child.mjs';
import { releaseQaPlan } from './start-release-qa.mjs';
import { canvasQaBuildOptions } from '../../apps/desktop/config/vite/canvas-performance-qa.ts';

const repo = '/fixture/vox';
const output = '/fixture/qa-new';
const env = { PATH: '/fixture/bin', EXEC_LOCAL_SIGNING_IDENTITY: 'Existing QA signer' };
test('release browser authentication requires an app-only bundle and directly owned packaged executable', () => {
  const plan = releaseQaPlan(repo, output, env);
  assert.equal(plan.build.args.includes('--no-bundle'), false);
  const bundleIndex = plan.build.args.indexOf('--bundles');
  assert.notEqual(bundleIndex, -1);
  assert.equal(plan.build.args[bundleIndex + 1], 'app');
  assert.equal(plan.configValue.bundle.active, true);
  assert.deepEqual(plan.configValue.bundle.targets, ['app']);
  assert.equal(plan.appBundle, `${output}/target/release/bundle/macos/Exec.app`);
  assert.equal(plan.binary, `${plan.appBundle}/Contents/MacOS/app-native`);
});
test('release callback bundles refuse OS temporary roots and normalized descendants before build', () => {
  const current = path.resolve(os.tmpdir());
  const roots = ['/tmp', '/private/tmp', '/var/tmp', '/private/var/tmp', current];
  if (current.startsWith('/private/var/')) roots.push(current.slice('/private'.length));
  else if (current.startsWith('/var/')) roots.push(`/private${current}`);
  for (const root of roots) {
    for (const location of [root, path.join(root, 'qa-new'), `${root}/ordinary/../qa-new`])
      assert.throws(() => releaseQaPlan(repo, location, env), /temporary/i);
  }
  assert.throws(() => releaseQaPlan(repo, '/ordinary/../private/tmp/qa-new', env), /temporary/i);
});
test('ordinary private callback bundles remain accepted at component boundaries', () => {
  for (const location of [output, '/fixture/private-qa/qa-new', '/tmp-not-temporary/qa-new', '/private/tmp-not-temporary/qa-new'])
    assert.doesNotThrow(() => releaseQaPlan(repo, location, env));
});
test('optimized QA chooses exact release feature, exclusive outputs and existing signer', () => {
  const plan = releaseQaPlan(repo, output, env);
  assert.deepEqual(plan.build.args, ['build', '--config', `${output}/tauri.release-qa.json`, '--features', 'isolated-release-qa', '--bundles', 'app', '--no-sign']);
  assert.equal(plan.env.NODE_ENV, 'production');
  assert.equal(plan.env.CARGO_TARGET_DIR, `${output}/target`);
  assert.equal(plan.env.EXEC_DEV_QA_ATTACH, '1');
  assert.equal(plan.env.EXEC_ISOLATED_QA, '');
  assert.equal(plan.env.EXEC_LOCAL_SIGNING_IDENTITY, env.EXEC_LOCAL_SIGNING_IDENTITY);
  assert.equal(plan.binary, `${output}/target/release/bundle/macos/Exec.app/Contents/MacOS/app-native`);
  assert.equal(plan.signer, `${repo}/scripts/build/desktop-signed-runner.sh`);
  assert.equal(plan.configValue.build.frontendDist, `${output}/frontend`);
  assert.equal(plan.configValue.build.beforeBuildCommand, '');
  assert.equal(plan.configValue.identifier, 'com.exec.app');
});
test('resource preparation keeps ordinary package cache paths while the QA native target stays exclusive', () => {
  const plan = releaseQaPlan(repo, output, { ...env, CARGO_TARGET_DIR: '/inherited/target' });
  assert.deepEqual(plan.preparationEnv, { ...env, NODE_ENV: 'production' });
  assert.equal(plan.env.CARGO_TARGET_DIR, `${output}/target`);
});
test('relative outputs, debug frontend and missing signing identity refuse before build', () => {
  assert.throws(() => releaseQaPlan(repo, 'relative', env));
  assert.throws(() => releaseQaPlan(repo, output, { ...env, TAURI_ENV_DEBUG: '1' }));
  assert.throws(() => releaseQaPlan(repo, output, {}));
  assert.throws(() => releaseQaPlan(repo, output, { ...env, CARGO_PROFILE_RELEASE_DEBUG_ASSERTIONS: 'true' }));
  for (const name of ['RUSTFLAGS', 'CARGO_ENCODED_RUSTFLAGS', 'CARGO_BUILD_RUSTFLAGS', 'CARGO_TARGET_AARCH64_APPLE_DARWIN_RUSTFLAGS'])
    assert.throws(() => releaseQaPlan(repo, output, { ...env, [name]: '-Copt-level=0' }));
  assert.throws(() => releaseQaPlan(repo, output, { ...env, CARGO_BUILD_TARGET: 'fixture-target' }));
  assert.doesNotThrow(() => releaseQaPlan(repo, output, { ...env, RUSTFLAGS: '', CARGO_PROFILE_RELEASE_LTO: '' }));
});
test('ordinary production excludes diagnostics even when the dev opt-in is set', () => {
  assert.deepEqual(canvasQaBuildOptions({}, 'build'), { enabled: false, frontendOutDir: undefined });
  assert.equal(canvasQaBuildOptions({ EXEC_CANVAS_PERFORMANCE_QA: '1' }, 'build').enabled, false);
  assert.equal(canvasQaBuildOptions({ EXEC_CANVAS_PERFORMANCE_QA: '1' }, 'serve').enabled, true);
  assert.equal(canvasQaBuildOptions({}, 'serve').enabled, false);
});
test('release QA requires the explicit build flag, exclusive absolute output and production frontend', () => {
  const release = { EXEC_ISOLATED_RELEASE_QA_BUILD: '1', EXEC_CANVAS_QA_FRONTEND_OUT_DIR: `${output}/frontend` };
  assert.deepEqual(canvasQaBuildOptions(release, 'build'), { enabled: true, frontendOutDir: `${output}/frontend` });
  assert.throws(() => canvasQaBuildOptions(release, 'serve'));
  assert.throws(() => canvasQaBuildOptions({ ...release, TAURI_ENV_DEBUG: '1' }, 'build'));
  assert.throws(() => canvasQaBuildOptions({ EXEC_ISOLATED_RELEASE_QA_BUILD: '1' }, 'build'));
  assert.throws(() => canvasQaBuildOptions({ ...release, EXEC_CANVAS_QA_FRONTEND_OUT_DIR: 'relative' }, 'build'));
  assert.throws(() => canvasQaBuildOptions({ EXEC_CANVAS_QA_FRONTEND_OUT_DIR: `${output}/frontend` }, 'build'));
});

function ownedFixture() {
  let now = 0, next = 0;
  const timers = new Map();
  const child = Object.assign(new EventEmitter(), { pid: 741, exitCode: null, signalCode: null });
  const signals = [];
  let error = null, spawns = 0;
  const owner = createQaChildOwner({
    spawn() { spawns += 1; return child; },
    kill(pid, signal) { signals.push([pid, signal]); if (error) throw error; },
    setTimer(callback, delay) { const id = ++next; timers.set(id, { callback, at: now + delay }); return id; },
    clearTimer(id) { timers.delete(id); },
  });
  async function advance(ms) {
    now += ms;
    for (const [id, timer] of [...timers]) if (timer.at <= now) { timers.delete(id); timer.callback(); }
    for (let i = 0; i < 10; i++) await Promise.resolve();
  }
  const run = () => owner.run('fixture', [], { detached: true }, 100000).catch(() => {});
  return { owner, child, signals, timers, advance, run, spawns: () => spawns,
    signalError: value => { error = value; } };
}
test('owned stop ends after TERM/KILL bounds while retaining unconfirmed exact child', async () => {
  const fx = ownedFixture(); void fx.run();
  let result = null;
  void fx.owner.stop().then(value => { result = value; }, value => { result = value; });
  await fx.advance(5000); await fx.advance(1000);
  assert.equal(result, 'unconfirmed');
  assert.deepEqual(fx.signals, [[-741, 'SIGTERM'], [-741, 'SIGKILL']]);
  assert.equal(fx.owner.hasUnconfirmedChild(), true);
  await assert.rejects(fx.owner.run('second', [], {}, 1000));
  assert.equal(fx.spawns(), 1);
});
test('EPERM is retained safely and never escapes a timer or signal handler', async () => {
  const fx = ownedFixture(); void fx.run();
  fx.signalError(Object.assign(new Error('fixture EPERM'), { code: 'EPERM' }));
  let result = null;
  void fx.owner.stop().then(value => { result = value; }, value => { result = value; });
  await fx.advance(5000); await fx.advance(1000);
  assert.equal(result, 'unconfirmed');
  assert.equal(fx.owner.hasUnconfirmedChild(), true);
});
test('child error with an existing PID cannot release ownership without exit confirmation', async () => {
  const fx = ownedFixture(); const running = fx.run();
  fx.child.emit('error', new Error('fixture event error'));
  await fx.advance(0); await fx.advance(5000); await fx.advance(1000); await running;
  assert.equal(fx.owner.hasUnconfirmedChild(), true);
});
test('confirmed exit releases only its exact child and clears the stop timers', async () => {
  const fx = ownedFixture(); const running = fx.run();
  const stopping = fx.owner.stop();
  fx.child.signalCode = 'SIGTERM'; fx.child.emit('exit', null, 'SIGTERM');
  assert.equal(await stopping, 'exited'); await running;
  assert.equal(fx.owner.hasUnconfirmedChild(), false);
  assert.equal(fx.timers.size, 0);
  assert.deepEqual(fx.signals, [[-741, 'SIGTERM']]);
});

const emptyRoute = { defaultHandler: null, handlers: [], ownBundle: false, competingBundle: false, defaultIsOwned: false };
const ownRoute = { defaultHandler: 'com.exec.app', handlers: ['com.exec.app'], ownBundle: true, competingBundle: false, defaultIsOwned: true };
const bundleInfo = { CFBundleIdentifier: 'com.exec.app', CFBundleExecutable: 'app-native',
  CFBundleURLTypes: [{ CFBundleURLSchemes: ['exec'] }] };

test('the packaged identity refuses a different executable, bundle or callback scheme', () => {
  assert.deepEqual(validateQaBundleInfo(bundleInfo), { identifier: 'com.exec.app', executable: 'app-native', scheme: 'exec' });
  for (const info of [
    { ...bundleInfo, CFBundleIdentifier: 'com.exec.app.qa' },
    { ...bundleInfo, CFBundleExecutable: '../app-native' },
    { ...bundleInfo, CFBundleURLTypes: [{ CFBundleURLSchemes: ['exec-qa'] }] },
    { ...bundleInfo, CFBundleURLTypes: [] },
    { ...bundleInfo, CFBundleURLTypes: [{ CFBundleURLSchemes: ['exec', 'other'] }] },
  ]) assert.throws(() => validateQaBundleInfo(info));
});
test('callback routing refuses competing defaults and same-identifier foreign bundles', () => {
  assert.doesNotThrow(() => validateQaRoute(emptyRoute));
  assert.doesNotThrow(() => validateQaRoute(ownRoute, true));
  for (const route of [
    { ...emptyRoute, defaultHandler: 'org.other.app' },
    { ...emptyRoute, handlers: ['org.other.app'] },
    { ...ownRoute, competingBundle: true },
    { ...ownRoute, defaultIsOwned: false },
    { ...ownRoute, ownBundle: false },
  ]) assert.throws(() => validateQaRoute(route));
  assert.throws(() => validateQaRoute(emptyRoute, true));
  assert.throws(() => validateQaRoute({ ...emptyRoute, handlers: Array(65).fill('com.exec.app') }));
  assert.throws(() => validateQaRoute({ ...emptyRoute, handlers: [null] }));
});
test('local app-only packaging cannot inherit notarization credentials', () => {
  const inherited = { ...env, APPLE_ID: 'synthetic', APPLE_PASSWORD: 'synthetic',
    APPLE_API_KEY: 'synthetic', APPLE_API_ISSUER: 'synthetic', APPLE_API_KEY_PATH: '/synthetic' };
  const plan = releaseQaPlan(repo, output, inherited);
  for (const key of Object.keys(inherited).filter(key => key.startsWith('APPLE_')))
    assert.equal(plan.env[key], undefined);
  assert.equal(plan.build.args.includes('--no-sign'), true);
  assert.equal(plan.configValue.bundle.createUpdaterArtifacts, false);
});

async function registrationFixture(t, routes) {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'exec-qa-route-test-')));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const appBundle = path.join(directory, 'Exec.app');
  await mkdir(appBundle);
  const calls = [];
  const run = async (command, args, timeout) => { calls.push({ command, args, timeout }); };
  const registration = createQaBundleRegistration({ appBundle }, async () => routes.shift());
  return { registration, run, calls, appBundle, directory };
}
test('callback registration and cleanup use only the exact owned bundle after confirmed exit', async t => {
  const fx = await registrationFixture(t, [emptyRoute, ownRoute, emptyRoute]);
  await fx.registration.register(fx.run);
  assert.equal(await fx.registration.cleanup('exited', fx.run), 'released');
  assert.deepEqual(fx.calls, [
    { command: LSREGISTER, args: ['-f', fx.appBundle], timeout: 15000 },
    { command: LSREGISTER, args: ['-u', fx.appBundle], timeout: 15000 },
  ]);
});
test('an unconfirmed app exit retains registration and never unregisters', async t => {
  const fx = await registrationFixture(t, [emptyRoute, ownRoute]);
  await fx.registration.register(fx.run);
  assert.equal(await fx.registration.cleanup('unconfirmed', fx.run), 'retained');
  assert.equal(fx.calls.length, 1);
  assert.deepEqual(fx.calls[0].args, ['-f', fx.appBundle]);
});
test('competing routing is refused before any registration mutation', async t => {
  const fx = await registrationFixture(t, [{ ...ownRoute, competingBundle: true }]);
  await assert.rejects(fx.registration.register(fx.run), /competing/);
  assert.equal(await fx.registration.cleanup('exited', fx.run), 'released');
  assert.deepEqual(fx.calls, []);
});
test('a registration attempt with failed verification still owns exact cleanup', async t => {
  const fx = await registrationFixture(t, [emptyRoute, emptyRoute, emptyRoute]);
  await assert.rejects(fx.registration.register(fx.run));
  assert.equal(await fx.registration.cleanup('exited', fx.run), 'released');
  assert.deepEqual(fx.calls.map(call => call.args), [['-f', fx.appBundle], ['-u', fx.appBundle]]);
});
test('cleanup refuses a replacement bundle inode without unregistering it', async t => {
  const fx = await registrationFixture(t, [emptyRoute, ownRoute]);
  await fx.registration.register(fx.run);
  // Preserve the original inode, so replacing the path cannot accidentally reuse it.
  const { rename } = await import('node:fs/promises');
  await rename(fx.appBundle, path.join(fx.directory, 'original.app'));
  await mkdir(fx.appBundle);
  await assert.rejects(fx.registration.cleanup('exited', fx.run));
  assert.equal(fx.calls.length, 1);
});
