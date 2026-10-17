#!/usr/bin/env node
// Runs the CHECKS manifest against the staged files (git pre-commit), or against every check
// with --all. Checks run concurrently at low priority with a bounded pool and a per-check
// deadline, so a commit never starves the machine or hangs. Any failure blocks the commit.
//
// Usage: run.mjs [--all] [--only id,id] [--list]

import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHECKS } from './checks.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const NICENESS = 10;
const TIMEOUT_MS = Number(process.env.HOOK_CHECK_TIMEOUT_MS ?? 15 * 60_000);
const CONCURRENCY = Math.max(1, Math.min(4, Math.floor(os.availableParallelism() / 2)));

export function selectChecks(files, { all = false, only = null } = {}) {
  return CHECKS.filter((check) => {
    if (only && !only.includes(check.id)) return false;
    return all || files.some((file) => new RegExp(check.match, 'u').test(file));
  });
}

export function stagedFiles() {
  const result = spawnSync('git', ['diff', '--cached', '--name-only', '--diff-filter=ACMRD', '-z'],
    { cwd: ROOT, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git diff --cached failed: ${result.stderr}`);
  return result.stdout.split('\0').filter(Boolean);
}

function environment(check) {
  const env = { ...process.env, ...check.env };
  env.PATH = `${path.join(os.homedir(), '.cargo/bin')}${path.delimiter}${env.PATH ?? ''}`;
  if (process.platform === 'darwin') {
    env.LIBRARY_PATH = `/Library/Developer/CommandLineTools/usr/lib/clang/21/lib/darwin:${env.LIBRARY_PATH ?? ''}`;
  }
  return env;
}

function missingDependencies(check) {
  const cwd = path.join(ROOT, check.cwd);
  if (check.command === 'npm' && !existsSync(path.join(cwd, 'node_modules'))) {
    return `Dependencies are not installed. Run: npm ci (in ${check.cwd})`;
  }
  return null;
}

export function runCheck(check) {
  const started = Date.now();
  const finish = (ok, output) => ({ check, ok, output, seconds: (Date.now() - started) / 1000 });
  const missing = missingDependencies(check);
  if (missing) return Promise.resolve(finish(false, missing));
  return new Promise((resolve) => {
    // Own process group so the deadline reaps the whole tree (cargo, go, node children).
    const child = spawn(check.command, check.args, {
      cwd: path.join(ROOT, check.cwd), env: environment(check), detached: true,
    });
    let output = '';
    let timedOut = false;
    const collect = (chunk) => { output += chunk; };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    try { if (child.pid) os.setPriority(child.pid, NICENESS); } catch { /* best effort */ }
    const timer = setTimeout(() => {
      timedOut = true;
      try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ }
    }, TIMEOUT_MS);
    child.on('error', (error) => { clearTimeout(timer); resolve(finish(false, `${check.command}: ${error.message}`)); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut) return resolve(finish(false, `${output}\nTimed out after ${TIMEOUT_MS / 1000}s`));
      const dirty = check.failOnOutput && output.trim() !== '';
      resolve(finish(code === 0 && !dirty, output));
    });
  });
}

export async function runAll(checks, concurrency = CONCURRENCY) {
  const results = [];
  const queue = [...checks];
  const worker = async () => {
    for (let check = queue.shift(); check; check = queue.shift()) {
      const result = await runCheck(check);
      console.log(`  ${result.ok ? '✓' : '✗'} ${check.id} (${result.seconds.toFixed(1)}s)`);
      results.push(result);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, checks.length) }, worker));
  return results;
}

async function main(argv) {
  const all = argv.includes('--all');
  const onlyArg = argv.indexOf('--only');
  const only = onlyArg >= 0 ? argv[onlyArg + 1].split(',') : null;
  const files = all ? [] : stagedFiles();
  const checks = selectChecks(files, { all, only });
  if (argv.includes('--list')) {
    for (const check of checks) console.log(check.id);
    return 0;
  }
  if (checks.length === 0) return 0;
  console.log(`pre-commit: ${checks.length} check(s)`);
  const failures = (await runAll(checks)).filter((result) => !result.ok);
  for (const { check, output } of failures) {
    console.error(`\n--- ${check.id}: ${check.command} ${check.args.join(' ')} (in ${check.cwd}) ---\n${output.trim()}`);
  }
  if (failures.length > 0) {
    console.error(`\npre-commit failed: ${failures.map((f) => f.check.id).join(', ')}. Fix these, then commit again.`);
    return 1;
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (error) => {
    console.error(`pre-commit: ${error.message}`);
    process.exitCode = 1;
  });
}
