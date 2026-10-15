#!/usr/bin/env node
// Opt-in, non-distributed release-profile QA. Root must stop its existing app first.
import assert from 'node:assert/strict';
import { createQaChildOwner } from './release-qa-child.mjs';
import { createQaBundleRegistration, verifyQaBundle } from './release-qa-bundle.mjs';
import { createHash } from 'node:crypto';
import { lstat, mkdir, open, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

export function releaseQaPlan(repo, output, environment = process.env) {
  if (!path.isAbsolute(output)) throw new Error('Use a new absolute output directory.');
  const currentTemp = path.resolve(os.tmpdir());
  const temporaryRoots = ['/tmp', '/private/tmp', '/var/tmp', '/private/var/tmp', currentTemp];
  if (currentTemp.startsWith('/private/var/')) temporaryRoots.push(currentTemp.slice('/private'.length));
  else if (currentTemp.startsWith('/var/')) temporaryRoots.push(`/private${currentTemp}`);
  if (temporaryRoots.some(root => {
    const relative = path.relative(root, path.resolve(output));
    return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
  })) throw new Error('Use an ordinary private output outside temporary directories.');
  if (environment.TAURI_ENV_DEBUG) throw new Error('Optimized QA cannot use a debug frontend.');
  if (!environment.EXEC_LOCAL_SIGNING_IDENTITY) throw new Error('Set the existing local QA signing identity.');
  if (Object.keys(environment).some(name => name.startsWith('CARGO_PROFILE_RELEASE_') && environment[name]))
    throw new Error('Use the unchanged ordinary release profile without environment overrides.');
  if (Object.keys(environment).some(name => name.endsWith('RUSTFLAGS') && environment[name]))
    throw new Error('Use the unchanged ordinary compiler flags without environment overrides.');
  if (environment.CARGO_BUILD_TARGET) throw new Error('Use the ordinary native host target.');
  const desktop = path.join(repo, 'apps/desktop');
  const frontend = path.join(output, 'frontend');
  const target = path.join(output, 'target');
  const config = path.join(output, 'tauri.release-qa.json');
  const appBundle = path.join(target, 'release/bundle/macos/Exec.app');
  const preparationEnv = { ...environment, NODE_ENV: 'production' };
  delete preparationEnv.CARGO_TARGET_DIR;
  const buildEnv = { ...environment };
  // No notarization or upload credentials enter this local app-only packaging step.
  for (const name of ['APPLE_ID', 'APPLE_PASSWORD', 'APPLE_API_KEY', 'APPLE_API_ISSUER', 'APPLE_API_KEY_PATH'])
    delete buildEnv[name];
  return {
    desktop, frontend, target, config, appBundle, preparationEnv,
    env: { ...buildEnv, NODE_ENV: 'production', CARGO_TARGET_DIR: target,
      EXEC_ISOLATED_QA: '', EXEC_DEV_QA_ATTACH: '1',
      EXEC_ISOLATED_RELEASE_QA_BUILD: '1', EXEC_CANVAS_QA_FRONTEND_OUT_DIR: frontend },
    configValue: { identifier: 'com.exec.app', productName: 'Exec',
      build: { frontendDist: frontend, beforeBuildCommand: '',
        runner: path.join(repo, 'scripts/build/desktop-cargo-runner.sh') }, bundle: { active: true, targets: ['app'], createUpdaterArtifacts: false } },
    build: { command: path.join(desktop, 'node_modules/.bin/tauri'),
      args: ['build', '--config', config, '--features', 'isolated-release-qa', '--bundles', 'app', '--no-sign'] },
    binary: path.join(appBundle, 'Contents/MacOS/app-native'),
    signer: path.join(repo, 'scripts/build/desktop-signed-runner.sh'),
  };
}

async function ordinary(directory) {
  const info = await lstat(directory);
  assert.ok(info.isDirectory() && !info.isSymbolicLink(), 'Use ordinary directories.');
  assert.equal(await realpath(directory), path.resolve(directory), 'Use canonical paths.');
}
async function main() {
  assert.equal(process.platform, 'darwin', 'Native release QA requires macOS.');
  const args = process.argv.slice(2);
  assert.equal(args.length, 2, 'Use --output-root <new absolute directory>.');
  assert.equal(args[0], '--output-root');
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const plan = releaseQaPlan(repo, args[1]);
  await ordinary(path.dirname(args[1]));
  // A live/stale socket requires root ownership review; never remove another app's socket.
  const socket = path.join(os.homedir(), 'Library/Application Support/com.exec.app/qa.sock');
  try { await lstat(socket); throw new Error('Stop the existing owned QA app before optimized QA.'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  await mkdir(args[1], { mode: 0o700 }); // Never replaces an existing artifact.
  const log = await open(path.join(args[1], 'build-and-app.log'), 'wx', 0o600);
  const owner = createQaChildOwner();
  const registration = createQaBundleRegistration(plan);
  const signal = () => { void owner.stop(); };
  process.on('SIGTERM', signal); process.on('SIGINT', signal);
  const run = (command, args, timeout = 1_800_000, environment = plan.env) => owner.run(command, args,
    { cwd: plan.desktop, env: environment, detached: true, stdio: ['ignore', log.fd, log.fd] }, timeout);
  try {
    await writeFile(plan.config, JSON.stringify(plan.configValue, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    await run('npm', ['run', 'prepare-execd-bundle'], 1_800_000, plan.preparationEnv);
    await run('npm', ['run', 'typecheck']);
    await run(path.join(plan.desktop, 'node_modules/.bin/vite'), ['build']);
    await run(plan.build.command, plan.build.args);
    await run('/usr/bin/codesign', ['--force', '--sign', plan.env.EXEC_LOCAL_SIGNING_IDENTITY, '--identifier', 'com.exec.app', '--deep', plan.appBundle], 15000);
    await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', plan.appBundle], 15000);
    const bundleIdentity = await verifyQaBundle(plan, run);
    await registration.register(run);
    const binary = await readFile(plan.binary);
    const manifest = { schema: 1, profile: 'release', instrumentation: 'isolated-release-qa',
      distribution: false, frontendMode: 'minified-safari13', nativeFeature: 'isolated-release-qa',
      bundleIdentity, executable: plan.binary,
      appSha256: createHash('sha256').update(binary).digest('hex'),
      platform: process.platform, architecture: process.arch, node: process.version,
      cpu: os.cpus()[0]?.model ?? 'unknown', logicalCpus: os.cpus().length, memoryBytes: os.totalmem(),
      target: plan.target, frontend: plan.frontend, builtAt: new Date().toISOString() };
    await writeFile(path.join(args[1], 'build-manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    console.info(JSON.stringify({ manifest: path.join(args[1], 'build-manifest.json'), profile: 'instrumented-release' }));
    // Existing signer verifies the executable, preserves release auth and execs with its PID.
    await run(plan.signer, [plan.binary], 12 * 60 * 60 * 1000);
  } finally {
    const outcome = await owner.stop();
    const cleanupOwner = createQaChildOwner();
    try {
      const cleanupRun = (command, args, timeout) => cleanupOwner.run(command, args,
        { cwd: plan.desktop, env: plan.env, detached: true, stdio: ['ignore', log.fd, log.fd] }, timeout);
      if (await registration.cleanup(outcome, cleanupRun) === 'retained')
        console.error('Owned QA callback registration is retained until app exit is confirmed.');
    } catch { console.error('Owned QA callback cleanup is unconfirmed. Preserve the private bundle.'); }
    finally { await cleanupOwner.stop(); await log.close(); }
    if (outcome === 'unconfirmed') console.error('Owned QA process exit is unconfirmed. Preserve this launcher and inspect its output.');
    process.off('SIGTERM', signal); process.off('SIGINT', signal);
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(() => { console.error('Optimized QA stopped. Inspect its private output directory.'); process.exitCode = 1; });
}
