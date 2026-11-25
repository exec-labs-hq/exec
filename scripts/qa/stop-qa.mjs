#!/usr/bin/env node
// Stop only this checkout's isolated QA launcher, app, and Vite server.
import { execFile as execFileCallback } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { listListenerPids } from '../dev/stop-dev-supervisors.mjs';
import { acquireQaBuildLease, clearQaBuild, qaBuildPaths } from './qa-build.mjs';

const execFile = promisify(execFileCallback);
const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const paths = qaBuildPaths(repo);
const launcher = join(repo, 'scripts', 'qa', 'start-qa.mjs');
const app = join(paths.target, 'debug', 'app-native');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function processIds(output) {
  return [...new Set(output.split(/\s+/).map(Number)
    .filter((pid) => Number.isSafeInteger(pid) && pid > 0 && pid !== process.pid))];
}

async function findPids(command, args) {
  try {
    const { stdout } = await execFile(command, args, { timeout: 5000, maxBuffer: 65536 });
    return processIds(stdout);
  } catch (error) {
    if (error.code === 1) return [];
    throw error;
  }
}

function escapeRegex(value) {
  return value.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
}

async function scopedPids() {
  const [launchers, apps, vite] = await Promise.all([
    findPids('pgrep', ['-f', `${escapeRegex(launcher)}([[:space:]]|$)`]),
    findPids('lsof', ['-nP', '-t', app]),
    listListenerPids(5174, paths.desktop),
  ]);
  return [...new Set([...launchers, ...apps, ...vite])];
}

async function waitForExit(pids, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const live = await scopedPids();
    if (!pids.some((pid) => live.includes(pid))) return;
    await sleep(100);
  }
}

async function stop() {
  const pids = await scopedPids();
  if (pids.length === 0) {
    process.stdout.write('[qa-stop] no isolated QA processes running\n');
    return;
  }
  process.stdout.write(`[qa-stop] stopping isolated QA processes: ${pids.join(', ')}\n`);
  for (const pid of pids) {
    try { process.kill(pid, 'SIGTERM'); } catch (error) {
      if (error.code !== 'ESRCH') throw error;
    }
  }
  await waitForExit(pids, 15000);
  const survivors = await scopedPids();
  if (survivors.length > 0) {
    process.stdout.write(`[qa-stop] forcing remaining QA processes: ${survivors.join(', ')}\n`);
    for (const pid of survivors) {
      try { process.kill(pid, 'SIGKILL'); } catch (error) {
        if (error.code !== 'ESRCH') throw error;
      }
    }
    await waitForExit(survivors, 3000);
  }
  const remaining = await scopedPids();
  if (remaining.length > 0) {
    throw new Error(`isolated QA processes still running: ${remaining.join(', ')}`);
  }
  process.stdout.write('[qa-stop] isolated QA app and server stopped; process memory released\n');
}

async function stopAndClean() {
  await stop();
  const lease = await acquireQaBuildLease(paths);
  try {
    if ((await scopedPids()).length > 0) throw new Error('Isolated QA restarted before cleanup.');
    await clearQaBuild(paths);
    process.stdout.write('[qa-stop] removed isolated QA build output\n');
  } finally {
    await lease.close();
  }
}

stopAndClean().catch((error) => {
  process.stderr.write(`[qa-stop] ${error.message}\n`);
  process.exitCode = 1;
});
