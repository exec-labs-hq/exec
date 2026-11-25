#!/usr/bin/env node
// Start one same-login QA app with its own frontend; never invoke make dev.
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rm } from 'node:fs/promises';
import { acquireQaBuildLease, prepareQaBuild, qaBuildEnvironment, qaBuildPaths, qaGroupStillOwned, recordQaGroup } from './qa-build.mjs';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const paths = qaBuildPaths(repo);
const { desktop } = paths;
const owned = [];
let interrupted = null;
let notifyInterrupted;
const interruption = new Promise((resolve) => { notifyInterrupted = resolve; });
const untilInterrupted = (completion) => Promise.race([completion, interruption]);

if (process.argv.includes('--full-stack')) {
  throw new Error('QA backend fixtures are not configured; this launcher runs the isolated UI bridge only');
}

function run(command, args, cwd, env = process.env) {
  if (interrupted) throw new Error('Isolated QA startup interrupted');
  const child = spawn(command, args, { cwd, env, stdio: ['inherit', 'inherit', 'inherit', lease.fd], detached: true });
  child.on('error', (error) => {
    process.stderr.write(`[qa] ${command} could not start: ${error.message}\n`);
  });
  // A leader can exit while a build worker and its inherited output stay live.
  // Address its group at exit, while this child still identifies its owner.
  if (child.pid) {
    // Keep an in-memory owner even if persisting the record fails.
    const index = owned.push({ pid: child.pid, started: null }) - 1;
    owned[index] = recordQaGroup(paths, child.pid);
    child.once('exit', () => stopGroup(owned[index]));
  }
  return child;
}

async function runOnce(command, args, cwd, env = process.env) {
  const child = run(command, args, cwd, env);
  const status = await new Promise((resolve, reject) => {
    child.once('exit', resolve);
    child.once('error', reject);
  });
  if (status !== 0) throw new Error(`${command} exited with ${status}`);
}

async function ready(url) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(1500) });
    return response.ok;
  } catch {
    return false;
  }
}

async function waitFor(url, child, seconds) {
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline) {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`Service exited before ${url} was ready`);
    }
    if (await ready(url)) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function stopGroup(group, signal = 'SIGTERM') {
  if (!qaGroupStillOwned(group)) return;
  try { process.kill(-group.pid, signal); } catch (error) {
    if (error.code !== 'ESRCH') process.stderr.write(`[qa] Could not stop a build process group: ${error.message}\n`);
  }
}

async function waitForGroups() {
  const deadline = Date.now() + 1000;
  while (owned.some(qaGroupStillOwned)) {
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return true;
}

const lease = await acquireQaBuildLease(paths);
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    interrupted ??= signal;
    notifyInterrupted();
    for (const group of owned) stopGroup(group);
  });
}

let prepared = false;
try {
  if (await ready('http://127.0.0.1:5174/auth/')) {
    throw new Error('QA Vite port 5174 is already in use; stop the old QA run first');
  }
  await prepareQaBuild(paths);
  prepared = true;
  const env = qaBuildEnvironment(paths.target);
  const vite = run('npm', ['run', 'dev', '--', '--host', '127.0.0.1', '--port', '5174', '--strictPort'], desktop, env);
  await untilInterrupted(waitFor('http://127.0.0.1:5174/auth/', vite, 30));

  await untilInterrupted(runOnce('npm', ['run', 'prepare-execd-bundle'], desktop, env));
  const tauri = run(join(desktop, 'node_modules', '.bin', 'tauri'),
    ['dev', '--config', 'src-tauri/tauri.qa.conf.json', '--no-watch'], desktop, env);
  process.exitCode = (await untilInterrupted(new Promise((resolve, reject) => {
    tauri.once('exit', (code) => resolve(code ?? 1));
    tauri.once('error', reject);
  }))) ?? 1;
} catch (error) {
  if (!interrupted) throw error;
} finally {
  try {
    for (const group of owned) stopGroup(group);
    let exited = await waitForGroups();
    if (!exited) {
      for (const group of owned) stopGroup(group, 'SIGKILL');
      exited = await waitForGroups();
    }
    if (prepared && exited) await rm(paths.groups, { force: true });
    if (!exited) {
      process.stderr.write('[qa] Some build processes are still running. Kept the build and its ownership record.\n');
      process.exitCode = 1;
    }
  } finally {
    await lease.close();
  }
  if (interrupted) process.exitCode = interrupted === 'SIGINT' ? 130 : 143;
}
