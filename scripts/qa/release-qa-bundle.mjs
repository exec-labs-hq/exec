import assert from 'node:assert/strict';
import { lstat, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const LSREGISTER = '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';
const METADATA = fileURLToPath(new URL('./release-qa-route.py', import.meta.url));
const LIMIT = 64 * 1024;

async function ordinary(file, directory) {
  const info = await lstat(file);
  assert.ok(!info.isSymbolicLink() && (directory ? info.isDirectory() : info.isFile()), 'Use ordinary QA bundle entries.');
  assert.equal(await realpath(file), path.resolve(file), 'Use canonical QA bundle entries.');
  return info;
}
async function json(file) {
  assert.ok((await ordinary(file, false)).size <= LIMIT, 'QA metadata exceeds its limit.');
  const bytes = await readFile(file);
  assert.ok(bytes.length <= LIMIT, 'QA metadata exceeds its limit.');
  return JSON.parse(bytes.toString('utf8'));
}
export function validateQaBundleInfo(info) {
  assert.equal(info.CFBundleIdentifier, 'com.exec.app', 'QA bundle identity changed.');
  assert.equal(info.CFBundleExecutable, 'app-native', 'QA declared executable changed.');
  assert.ok(Array.isArray(info.CFBundleURLTypes), 'QA callback scheme is absent.');
  const schemes = info.CFBundleURLTypes.flatMap(type => {
    assert.ok(type && Array.isArray(type.CFBundleURLSchemes), 'QA callback schemes are invalid.');
    return type.CFBundleURLSchemes;
  });
  assert.deepEqual(schemes, ['exec'], 'QA callback scheme changed.');
  return { identifier: info.CFBundleIdentifier, executable: info.CFBundleExecutable, scheme: 'exec' };
}
export async function verifyQaBundle(plan, run) {
  for (const directory of [plan.appBundle, path.join(plan.appBundle, 'Contents'), path.dirname(plan.binary)])
    await ordinary(directory, true);
  assert.ok((await ordinary(plan.binary, false)).mode & 0o111, 'QA bundle executable is not executable.');
  const plist = path.join(plan.appBundle, 'Contents/Info.plist');
  assert.ok((await ordinary(plist, false)).size <= LIMIT, 'QA bundle metadata exceeds its limit.');
  const output = path.join(path.dirname(plan.config), 'bundle-info.json');
  await run('/usr/bin/plutil', ['-convert', 'json', '-o', output, '--', plist], 15000);
  const identity = validateQaBundleInfo(await json(output));
  assert.equal(plan.binary, path.join(plan.appBundle, 'Contents/MacOS', identity.executable));
  return { ...identity, bundle: plan.appBundle };
}

export function validateQaRoute(route, requireOwned = false) {
  assert.ok(route && typeof route === 'object' && !Array.isArray(route));
  assert.deepEqual(Object.keys(route).sort(), ['competingBundle', 'defaultHandler', 'defaultIsOwned', 'handlers', 'ownBundle']);
  assert.ok(route.defaultHandler === null || (typeof route.defaultHandler === 'string' && route.defaultHandler.length <= 256));
  assert.ok(Array.isArray(route.handlers) && route.handlers.length <= 64
    && route.handlers.every(value => typeof value === 'string' && value.length <= 256));
  for (const key of ['ownBundle', 'competingBundle', 'defaultIsOwned']) assert.equal(typeof route[key], 'boolean');
  if (requireOwned) {
    assert.equal(route.defaultHandler, 'com.exec.app', 'QA callback handler is unavailable.');
    assert.deepEqual(route.handlers, ['com.exec.app'], 'QA callback handlers changed.');
    assert.ok(route.ownBundle && route.defaultIsOwned && !route.competingBundle, 'QA callback does not target its owned bundle.');
  } else {
    assert.ok(!route.competingBundle, 'A competing Exec bundle is registered.');
    assert.ok(route.defaultHandler === null || route.defaultHandler === 'com.exec.app', 'A competing callback handler is registered.');
    assert.ok(route.handlers.every(value => value === 'com.exec.app'), 'A competing callback handler is registered.');
    if (route.defaultHandler !== null || route.handlers.length)
      assert.ok(route.ownBundle && route.defaultIsOwned, 'A competing Exec callback route is registered.');
  }
  return route;
}
async function inspectQaRoute(plan, run, name) {
  const output = path.join(path.dirname(plan.config), `route-${name}.json`);
  await run('/usr/bin/env', ['python3', METADATA, '--bundle', plan.appBundle, '--output', output], 15000);
  return json(output);
}

/** One exact private registration follows the existing directly owned app lifetime. */
export function createQaBundleRegistration(plan, inspect = inspectQaRoute) {
  let attempted = false;
  let identity = null;
  return {
    async register(run) {
      const info = await ordinary(plan.appBundle, true);
      identity = { dev: info.dev, ino: info.ino };
      validateQaRoute(await inspect(plan, run, 'before'));
      // A partial or uncertain register still owns this exact cleanup, never another bundle.
      attempted = true;
      await run(LSREGISTER, ['-f', plan.appBundle], 15000);
      validateQaRoute(await inspect(plan, run, 'after'), true);
    },
    async cleanup(outcome, run) {
      if (!attempted) return 'released';
      if (outcome !== 'exited') return 'retained';
      const info = await ordinary(plan.appBundle, true);
      assert.ok(identity && info.dev === identity.dev && info.ino === identity.ino, 'Owned QA bundle identity changed.');
      await run(LSREGISTER, ['-u', plan.appBundle], 15000);
      const route = await inspect(plan, run, 'cleanup');
      assert.equal(route.ownBundle, false, 'Owned QA callback registration is still present.');
      attempted = false;
      return 'released';
    },
  };
}
