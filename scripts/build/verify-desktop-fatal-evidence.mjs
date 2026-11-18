#!/usr/bin/env node

/**
 * Exercises a built macOS application through the same non-unwinding panic
 * path that caused the reported packaged crash. The proof owns a temporary
 * HOME, so it neither reads nor mutates a developer's real diagnostics.
 */
import { constants } from 'node:fs';
import { access, lstat, mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile as execFileCallback, spawn } from 'node:child_process';
import { promisify } from 'node:util';

const execFile = promisify(execFileCallback);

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

    const records = await readPrimaryRecords(temporaryHome);
    const rootCause = records[0];
    for (const record of records) {
      assertRecord(record, outcome.pid);
      assert(record.process.epoch === rootCause.process.epoch, 'all panic records must share process epoch');
    }
    assert(
      rootCause.panic_payload === 'EXEC_FATAL_TEST_TRIGGER=nounwind',
      `expected root-cause nounwind panic payload, got ${String(rootCause.panic_payload)}`,
    );
    if (records.length === 2) {
      assert(records[1].sequence === rootCause.sequence + 1, 'nounwind abort record must follow root-cause sequence');
      assert(
        String(records[1].panic_payload ?? '').includes('cannot unwind'),
        'second panic record must be the extern C cannot-unwind boundary abort',
      );
    }
    await assertOwnerOnlyPermissions(temporaryHome);
    process.stdout.write(
      `fatal evidence proof passed: pid=${rootCause.process.pid} epoch=${rootCause.process.epoch}\n`,
    );
  });
}

export async function verifyDesktopFatalEvidenceSuite(app) {
  const executable = await bundleExecutable(app);
  await verifyDesktopFatalEvidence(app);
  await verifySignalClassification(executable, 'sigterm', 'SIGTERM');
  await verifySignalClassification(executable, 'sigint', 'SIGINT');
}

export async function verifyDesktopFatalSymbolication(app, dsymPath, architecture, { run = execFile } = {}) {
  assert(['arm64', 'x86_64'].includes(architecture), `unsupported architecture: ${String(architecture)}`);
  const dsymMetadata = await lstat(dsymPath);
  assert(dsymMetadata.isDirectory() && !dsymMetadata.isSymbolicLink(), `expected a regular dSYM directory at ${dsymPath}`);
  const executable = await bundleExecutable(app);
  const { stdout: nmStdout } = await run('/usr/bin/nm', [executable], {
    timeout: 15_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  assert(
    !nmStdout.includes('panic_across_nounwind_boundary'),
    'packaged executable still exposes local symbol panic_across_nounwind_boundary',
  );

  return withTemporaryHome(async (temporaryHome) => {
    const outcome = await runFatalTrigger(executable, temporaryHome, 'nounwind', '1');
    if (outcome.code === 0 && outcome.signal === null) {
      throw new Error('fatal symbolication trigger exited successfully instead of aborting');
    }
    const records = await readPrimaryRecords(temporaryHome);
    const rootCause = records[0];
    assertRecord(rootCause, outcome.pid);
    assert(
      rootCause.panic_payload === 'EXEC_FATAL_TEST_TRIGGER=nounwind',
      `expected root-cause nounwind panic payload, got ${String(rootCause.panic_payload)}`,
    );
    const loadAddress = rootCause.executable_load_address;
    assert(
      typeof loadAddress === 'string' && /^0x[0-9a-fA-F]+$/.test(loadAddress),
      `expected hex executable_load_address, got ${String(loadAddress)}`,
    );
    assert(
      typeof rootCause.backtrace === 'string' && rootCause.backtrace.length > 0,
      'expected non-empty fatal backtrace when EXEC_FATAL_BACKTRACE=1',
    );
    assert(
      !rootCause.backtrace.includes('panic_across_nounwind_boundary'),
      'stripped backtrace must not contain local symbol panic_across_nounwind_boundary',
    );
    const addrs = [...new Set(rootCause.backtrace.match(/0x[0-9a-fA-F]+/g) ?? [])];
    assert(addrs.length > 0, 'expected hex frame addresses in fatal backtrace');
    const { stdout: symbolicated } = await run(
      '/usr/bin/atos',
      ['-o', dsymPath, '-arch', architecture, '-l', loadAddress, ...addrs],
      { timeout: 30_000, maxBuffer: 4 * 1024 * 1024 },
    );
    assert(symbolicated.includes('panic_across_nounwind_boundary'), 'atos did not resolve panic_across_nounwind_boundary');
    assert(symbolicated.includes('main.rs:'), 'atos did not resolve main.rs line table');
    process.stdout.write(`fatal symbolication proof passed: load=${loadAddress} frames=${addrs.length}\n`);
    return symbolicated;
  });
}

function readArguments(arguments_) {
  const all = arguments_.at(-1) === ALL_FLAG;
  const values = all ? arguments_.slice(0, -1) : arguments_;
  if (values.length !== 2 || values[0] !== APP_FLAG) {
    throw new Error('usage: node scripts/verify-desktop-fatal-evidence.mjs --app /path/to/Exec.app [--all]');
  }
  return { app: values[1], all };
}

export async function bundleExecutable(app) {
  const infoPlist = join(app, 'Contents', 'Info.plist');
  const plistMetadata = await lstat(infoPlist);
  if (!plistMetadata.isFile() || plistMetadata.isSymbolicLink()) {
    throw new Error(`expected a regular Info.plist at ${infoPlist}`);
  }
  const { stdout } = await execFile(
    '/usr/bin/plutil',
    ['-extract', 'CFBundleExecutable', 'raw', '-o', '-', infoPlist],
    { timeout: 5_000, maxBuffer: 64 * 1024 },
  );
  const mainExecutable = stdout.trim();
  if (!/^[A-Za-z0-9._-]+$/.test(mainExecutable)) {
    throw new Error(`Invalid CFBundleExecutable value: ${mainExecutable}`);
  }
  const executable = join(app, 'Contents', 'MacOS', mainExecutable);
  const executableMetadata = await lstat(executable);
  if (!executableMetadata.isFile() || executableMetadata.isSymbolicLink()) {
    throw new Error(`expected a regular executable at ${executable}`);
  }
  await access(executable, constants.X_OK);
  return executable;
}

function runFatalTrigger(executable, temporaryHome, trigger = 'nounwind', backtrace = '0') {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, [], {
      detached: false,
      env: {
        ...process.env,
        HOME: temporaryHome,
        EXEC_FATAL_BACKTRACE: backtrace,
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

function packagedDiagnosticsRoot(temporaryHome) {
  return join(temporaryHome, 'Library', 'Application Support', 'com.exec.app', 'diagnostics', 'packaged');
}

async function readPrimaryRecords(temporaryHome) {
  const root = packagedDiagnosticsRoot(temporaryHome);
  const crashes = join(root, 'crashes');
  const names = await readdir(crashes);
  const primary = names.filter((name) => name.startsWith('panic-') && name.endsWith('.json') && !name.endsWith('.backtrace.json'));
  if (primary.length < 1 || primary.length > 2) {
    throw new Error(`expected 1 or 2 primary fatal records, found ${primary.length}`);
  }
  const records = await Promise.all(primary.map(async (name) => {
    const parsed = JSON.parse(await readFile(join(crashes, name), 'utf8'));
    return { root, crashes, path: join(crashes, name), ...parsed };
  }));
  return records.sort((left, right) => Number(left.sequence ?? 0) - Number(right.sequence ?? 0));
}

async function readPriorRun(temporaryHome) {
  const runtime = join(packagedDiagnosticsRoot(temporaryHome), 'runtime');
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
  const root = packagedDiagnosticsRoot(temporaryHome);
  for (const path of [root, join(root, 'crashes'), join(root, 'runtime')]) {
    const mode = (await stat(path)).mode & 0o777;
    assert(mode === 0o700, `expected owner-only directory permissions at ${path}`);
  }
  const primaries = (await readdir(join(root, 'crashes'))).filter(
    (name) => name.startsWith('panic-') && name.endsWith('.json') && !name.endsWith('.backtrace.json'),
  );
  assert(primaries.length >= 1, 'expected at least one crash record file');
  for (const primary of primaries) {
    const mode = (await stat(join(root, 'crashes', primary))).mode & 0o777;
    assert(mode === 0o600, `expected owner-only crash record permissions at ${primary}`);
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main();
}
