#!/usr/bin/env node

/**
 * Exercises a built macOS application through the same non-unwinding panic
 * path that caused the reported packaged crash. The proof owns a temporary
 * HOME, so it neither reads nor mutates a developer's real diagnostics.
 */
import { constants } from 'node:fs';
import { access, mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const APP_FLAG = '--app';
const ALL_FLAG = '--all';
const MAX_EXIT_WAIT_MS = 20_000;

async function main() {
  const { app, all } = readArguments(process.argv.slice(2));
  if (all) {
    await verifyDesktopFatalEvidenceSuite(app);
  } else {
    await verifyDesktopFatalEvidence(app);
  }
}

export async function verifyDesktopFatalEvidence(app) {
  const executable = await bundleExecutable(app);
  return withTemporaryHome(async (temporaryHome) => {
    const outcome = await runFatalTrigger(executable, temporaryHome);
    if (outcome.code === 0 && outcome.signal === null) {
      throw new Error('fatal proof trigger exited successfully instead of aborting');
    }

    const record = await readPrimaryRecord(temporaryHome);
    assertRecord(record, outcome.pid);
    await assertOwnerOnlyPermissions(temporaryHome);
    process.stdout.write(
      `fatal evidence proof passed: pid=${record.process.pid} epoch=${record.process.epoch}\n`,
    );
  });
}

export async function verifyDesktopFatalEvidenceSuite(app) {
  const executable = await bundleExecutable(app);
  await verifyDesktopFatalEvidence(app);
  await verifySignalClassification(executable, 'sigterm', 'SIGTERM');
  await verifySignalClassification(executable, 'sigint', 'SIGINT');
}

function readArguments(arguments_) {
  const all = arguments_.at(-1) === ALL_FLAG;
  const values = all ? arguments_.slice(0, -1) : arguments_;
  if (values.length !== 2 || values[0] !== APP_FLAG) {
    throw new Error('usage: node scripts/verify-desktop-fatal-evidence.mjs --app /path/to/Exec.app [--all]');
  }
  return { app: values[1], all };
}

async function bundleExecutable(app) {
  const macosDirectory = join(app, 'Contents', 'MacOS');
  const candidates = await readdir(macosDirectory);
  if (candidates.length !== 1) {
    throw new Error(`expected exactly one executable in ${macosDirectory}, found ${candidates.length}`);
  }
  const executable = join(macosDirectory, candidates[0]);
  await access(executable, constants.X_OK);
  return executable;
}

function runFatalTrigger(executable, temporaryHome, trigger = 'nounwind') {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, [], {
      detached: false,
      env: {
        ...process.env,
        HOME: temporaryHome,
        EXEC_FATAL_BACKTRACE: '0',
        EXEC_FATAL_TEST_TRIGGER: trigger,
      },
      stdio: 'ignore',
    });
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`fatal proof timed out after ${MAX_EXIT_WAIT_MS} ms`));
    }, MAX_EXIT_WAIT_MS);
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, pid: child.pid });
    });
  });
}

async function verifySignalClassification(executable, trigger, expectedSignal) {
  await withTemporaryHome(async (temporaryHome) => {
    const termination = await runFatalTrigger(executable, temporaryHome, trigger);
    if (termination.code === 0 && termination.signal === null) {
      throw new Error(`${trigger} proof exited successfully instead of terminating`);
    }
    const confirmation = await runFatalTrigger(executable, temporaryHome, 'verify-prior-run');
    if (confirmation.code !== 0 || confirmation.signal !== null) {
      throw new Error('prior-run verifier must exit successfully after bootstrap classification');
    }
    const prior = await readPriorRun(temporaryHome);
    assert(prior.classification === 'signal_terminated', `expected signal classification for ${trigger}`);
    assert(prior.signal === expectedSignal, `expected ${expectedSignal} marker`);
    process.stdout.write(`signal evidence proof passed: ${expectedSignal}\n`);
  });
}

async function withTemporaryHome(work) {
  const temporaryHome = await mkdtemp(join(tmpdir(), 'exec-fatal-proof-'));
  try {
    return await work(temporaryHome);
  } finally {
    await rm(temporaryHome, { recursive: true, force: true });
  }
}

async function readPrimaryRecord(temporaryHome) {
  const root = join(
    temporaryHome,
    'Library',
    'Application Support',
    'com.exec.app',
    'diagnostics',
    'packaged',
  );
  const crashes = join(root, 'crashes');
  const names = await readdir(crashes);
  const primary = names.filter((name) => name.startsWith('panic-') && name.endsWith('.json') && !name.endsWith('.backtrace.json'));
  if (primary.length !== 1) {
    throw new Error(`expected one primary fatal record, found ${primary.length}`);
  }
  const record = JSON.parse(await readFile(join(crashes, primary[0]), 'utf8'));
  return { root, crashes, path: join(crashes, primary[0]), ...record };
}

async function readPriorRun(temporaryHome) {
  const runtime = join(
    temporaryHome,
    'Library',
    'Application Support',
    'com.exec.app',
    'diagnostics',
    'packaged',
    'runtime',
  );
  const names = await readdir(runtime);
  const priorRuns = names.filter((name) => name.startsWith('previous-run-') && name.endsWith('.json'));
  if (priorRuns.length !== 1) {
    throw new Error(`expected one prior-run record, found ${priorRuns.length}`);
  }
  return JSON.parse(await readFile(join(runtime, priorRuns[0]), 'utf8'));
}

function assertRecord(record, childPid) {
  assert(record.schema_version === 0, 'expected v0 record');
  assert(record.kind === 'panic', 'expected panic record');
  assert(record.primary_written === true, 'expected synced primary record');
  assert(record.build?.channel === 'packaged', 'expected packaged channel');
  assert(typeof record.build?.app_version === 'string' && record.build.app_version.length > 0, 'missing app version');
  assert(/^[0-9a-f]{40}$/i.test(record.build?.commit_sha ?? ''), 'release record requires a full commit SHA');
  assert(typeof record.build?.os === 'string' && record.build.os.length > 0, 'missing OS identity');
  assert(typeof record.build?.os_version === 'string' && record.build.os_version.length > 0, 'missing OS version');
  assert(typeof record.build?.arch === 'string' && record.build.arch.length > 0, 'missing architecture');
  assert(record.process?.pid === childPid, 'record PID must join the launched app process');
  assert(typeof record.process?.parent_pid === 'number', 'missing parent PID');
  assert(typeof record.process?.epoch === 'string' && record.process.epoch.length > 0, 'missing epoch');
  assert(typeof record.process?.started_at === 'string' && record.process.started_at.length > 0, 'missing start time');
  assert(typeof record.sequence === 'number' && record.sequence > 0, 'missing sequence');
}

async function assertOwnerOnlyPermissions(temporaryHome) {
  const root = join(
    temporaryHome,
    'Library',
    'Application Support',
    'com.exec.app',
    'diagnostics',
    'packaged',
  );
  for (const path of [root, join(root, 'crashes'), join(root, 'runtime')]) {
    const mode = (await stat(path)).mode & 0o777;
    assert(mode === 0o700, `expected owner-only directory permissions at ${path}`);
  }
  const primary = (await readdir(join(root, 'crashes'))).find(
    (name) => name.startsWith('panic-') && name.endsWith('.json') && !name.endsWith('.backtrace.json'),
  );
  const mode = (await stat(join(root, 'crashes', primary))).mode & 0o777;
  assert(mode === 0o600, 'expected owner-only crash record permissions');
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main();
}
