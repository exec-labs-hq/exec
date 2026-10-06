#!/usr/bin/env node
// Start one same-login QA app with its own frontend; never invoke make dev.
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const desktop = join(repo, 'apps', 'desktop');
const owned = [];

if (process.argv.includes('--full-stack')) {
  throw new Error('QA backend fixtures are not configured; this launcher runs the isolated UI bridge only');
}

function run(command, args, cwd, env = process.env) {
  const child = spawn(command, args, { cwd, env, stdio: 'inherit', detached: true });
  owned.push(child);
  child.on('error', (error) => {
    process.stderr.write(`[qa] ${command} could not start: ${error.message}\n`);
  });
  return child;
}

async function runOnce(command, args, cwd, env = process.env) {
  const child = run(command, args, cwd, env);
  const status = await new Promise((resolve, reject) => {
    child.once('exit', resolve);
    child.once('error', reject);
  });
  owned.splice(owned.indexOf(child), 1);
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
  for (let attempt = 0; attempt < seconds * 4; attempt++) {
    if (await ready(url)) return;
    if (child && (child.exitCode !== null || child.signalCode !== null)) {
      throw new Error(`Service exited before ${url} was ready`);
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function stopOwned() {
  for (const child of owned.reverse()) {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) continue;
    try { process.kill(-child.pid, 'SIGTERM'); } catch { /* already exited */ }
  }
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    stopOwned();
    process.exit(signal === 'SIGINT' ? 130 : 143);
  });
}
process.on('exit', stopOwned);

if (await ready('http://127.0.0.1:5174/auth/')) {
  throw new Error('QA Vite port 5174 is already in use; stop the old QA run first');
}
const vite = run('npm', ['run', 'dev', '--', '--host', '127.0.0.1', '--port', '5174'], desktop);
await waitFor('http://127.0.0.1:5174/auth/', vite, 30);

const env = {
  ...process.env,
  EXEC_ISOLATED_QA: '1',
  EXEC_LOCAL_SIGNING_IDENTITY: process.env.EXEC_LOCAL_SIGNING_IDENTITY ||
    'Exec Local QA Code Signing',
  CARGO_TARGET_DIR: join(desktop, 'src-tauri', 'target', 'qa'),
  EXEC_API_BASE_URL: 'http://127.0.0.1:1',
};
for (const name of Object.keys(env)) {
  if (/(_API_KEY|_SECRET|_PASSWORD|_CREDENTIALS|_TOKEN)$/.test(name) ||
      /^(AWS_|GH_TOKEN$|GITHUB_TOKEN$|DATABASE_URL$)/.test(name)) {
    delete env[name];
  }
}
await runOnce('npm', ['run', 'prepare-execd-bundle'], desktop, env);
const tauri = run(join(desktop, 'node_modules', '.bin', 'tauri'),
  ['dev', '--config', 'src-tauri/tauri.qa.conf.json', '--no-watch'], desktop, env);
const status = await new Promise((resolve) => tauri.once('exit', resolve));
stopOwned();
process.exit(status ?? 1);
