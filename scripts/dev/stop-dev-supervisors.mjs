import { execFile as execFileCallback } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFile = promisify(execFileCallback);

// The grace a process is given to exit on SIGTERM before it is forced, and the
// shorter grace after SIGKILL for the OS to reap it.
export const STOP_DEADLINE_MS = 15_000;
export const FORCE_GRACE_MS = 3_000;
export const STOP_POLL_INTERVAL_MS = 100;
const PROCESS_LOOKUP_TIMEOUT_MS = 5_000;
const PROCESS_LOOKUP_MAX_BUFFER = 64 * 1024;
const DEFAULT_API_PORT = 8080;
const VITE_PORT = 5173;

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function escapeExtendedRegularExpression(value) {
  return value.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
}

function parseProcessIds(output) {
  return [...new Set(output
    .split(/\s+/)
    .map((value) => Number(value))
    .filter((value) => Number.isSafeInteger(value) && value > 0 && value !== process.pid))];
}

function configuredPort(value) {
  const port = Number(value);
  return Number.isInteger(port) && port >= 1 && port <= 65_535 ? port : null;
}

export function supervisorPattern(root) {
  const supervisor = path.join(path.resolve(root), 'scripts', 'dev', 'dev-supervisor.mjs');
  return `${escapeExtendedRegularExpression(supervisor)}([[:space:]]|$)`;
}

export async function listSupervisorPids(root, { execFileFn = execFile } = {}) {
  try {
    const { stdout } = await execFileFn('pgrep', ['-f', supervisorPattern(root)], {
      encoding: 'utf8',
      timeout: PROCESS_LOOKUP_TIMEOUT_MS,
      maxBuffer: PROCESS_LOOKUP_MAX_BUFFER,
    });
    return parseProcessIds(stdout);
  } catch (error) {
    if (error?.code === 1) return [];
    if (error?.code === 'ENOENT') throw new Error('pgrep is required to stop foreground make dev supervisors.');
    throw new Error(`could not find foreground make dev supervisors: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function listLsofPids(args, { execFileFn = execFile } = {}) {
  try {
    const { stdout } = await execFileFn('lsof', args, {
      encoding: 'utf8',
      timeout: PROCESS_LOOKUP_TIMEOUT_MS,
      maxBuffer: PROCESS_LOOKUP_MAX_BUFFER,
    });
    return parseProcessIds(stdout);
  } catch (error) {
    if (error?.code === 1) return [];
    if (error?.code === 'ENOENT') throw new Error('lsof is required to stop direct local development processes.');
    throw new Error(`could not find direct local development processes: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function processCurrentWorkingDirectory(pid, { execFileFn = execFile } = {}) {
  try {
    const { stdout } = await execFileFn('lsof', ['-nP', '-a', '-p', String(pid), '-d', 'cwd', '-Fpn'], {
      encoding: 'utf8',
      timeout: PROCESS_LOOKUP_TIMEOUT_MS,
      maxBuffer: PROCESS_LOOKUP_MAX_BUFFER,
    });
    return stdout.split(/\r?\n/).find((line) => line.startsWith('n'))?.slice(1) ?? null;
  } catch (error) {
    if (error?.code === 1) return null;
    if (error?.code === 'ENOENT') throw new Error('lsof is required to stop direct local development processes.');
    throw new Error(`could not inspect direct local development process ${pid}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export async function configuredApiPort(root, {
  environment = process.env,
  readFileFn = readFile,
} = {}) {
  const environmentPort = configuredPort(environment.EXEC_API_PORT);
  if (environmentPort !== null) return environmentPort;

  try {
    const source = await readFileFn(path.join(path.resolve(root), '.env'), 'utf8');
    const line = source.split(/\r?\n/).find((value) => /^\s*EXEC_API_PORT\s*=/.test(value));
    const filePort = configuredPort(line?.replace(/^\s*EXEC_API_PORT\s*=\s*/, '').replace(/\s*(?:#.*)?$/, '').replace(/^["']|["']$/g, ''));
    return filePort ?? DEFAULT_API_PORT;
  } catch (error) {
    if (error?.code === 'ENOENT') return DEFAULT_API_PORT;
    throw new Error(`could not read the local API port: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export async function listListenerPids(port, expectedCwd, { execFileFn = execFile } = {}) {
  const pids = await listLsofPids(['-nP', '-t', `-iTCP:${port}`, '-sTCP:LISTEN'], { execFileFn });
  const matchingPids = await Promise.all(pids.map(async (pid) => {
    const cwd = await processCurrentWorkingDirectory(pid, { execFileFn });
    return cwd === expectedCwd ? pid : null;
  }));
  return matchingPids.filter((pid) => pid !== null);
}

export async function listDirectDevelopmentPids(root, {
  execFileFn = execFile,
  readFileFn = readFile,
  environment = process.env,
} = {}) {
  const resolvedRoot = path.resolve(root);
  const apiPort = await configuredApiPort(resolvedRoot, { environment, readFileFn });
  const apiDirectory = path.join(resolvedRoot, 'services', 'api');
  const desktopDirectory = path.join(resolvedRoot, 'apps', 'desktop');
  const debugApp = path.join(desktopDirectory, 'src-tauri', 'target', 'debug', 'app-native');
  const [apiPids, vitePids, appPids] = await Promise.all([
    listListenerPids(apiPort, apiDirectory, { execFileFn }),
    listListenerPids(VITE_PORT, desktopDirectory, { execFileFn }),
    listLsofPids(['-nP', '-t', debugApp], { execFileFn }),
  ]);
  return [...new Set([...apiPids, ...vitePids, ...appPids])];
}

// The local engine (execd) and worker CLI (execctl) are spawned by the desktop
// app, not by the supervisor, and an abnormally terminated app leaves the engine
// orphaned to init while it still holds the data-root lock. Match only binaries
// launched from this checkout's build output or staged sidecars, so a separately
// installed Exec.app is never touched.
export function daemonPattern(root) {
  const base = path.join(path.resolve(root), 'apps', 'desktop', 'src-tauri');
  return `${escapeExtendedRegularExpression(base)}/(target|binaries)/.*exec(d|ctl)`;
}

export async function listDaemonPids(root, { execFileFn = execFile } = {}) {
  try {
    const { stdout } = await execFileFn('pgrep', ['-f', daemonPattern(root)], {
      encoding: 'utf8',
      timeout: PROCESS_LOOKUP_TIMEOUT_MS,
      maxBuffer: PROCESS_LOOKUP_MAX_BUFFER,
    });
    return parseProcessIds(stdout);
  } catch (error) {
    if (error?.code === 1) return [];
    if (error?.code === 'ENOENT') throw new Error('pgrep is required to stop the local engine.');
    throw new Error(`could not find the local engine: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function processIsAlive(pid, kill = process.kill) {
  try {
    kill(pid, 0);
    return true;
  } catch (error) {
    if (error?.code === 'ESRCH') return false;
    if (error?.code === 'EPERM') return true;
    throw error;
  }
}

function signalProcess(pid, signal, kill = process.kill) {
  try {
    kill(pid, signal);
  } catch (error) {
    if (error?.code !== 'ESRCH') throw error;
  }
}

async function waitForExit(pids, { kill, now, sleepFn, deadlineMs, pollIntervalMs }) {
  if (pids.length === 0) return [];
  const deadline = now() + deadlineMs;
  for (;;) {
    const alive = pids.filter((pid) => processIsAlive(pid, kill));
    if (alive.length === 0) return [];
    if (now() >= deadline) return alive;
    await sleepFn(Math.min(pollIntervalMs, Math.max(0, deadline - now())));
  }
}

// A stop must converge. It requests a graceful exit, waits a bounded grace, then
// forces any survivor with SIGKILL and waits again. It never throws because it
// could not stop something: a lingering development process, or an orphaned
// engine still holding the data-root lock, is precisely the failure this command
// exists to prevent, so it always does everything it can and reports the result.
async function stopProcesses({
  pids,
  singularProcessLabel,
  pluralProcessLabel,
  emptyMessage,
  kill,
  write,
  now,
  sleepFn,
  deadlineMs,
  pollIntervalMs,
  forceGraceMs = FORCE_GRACE_MS,
}) {
  if (pids.length === 0) {
    write(emptyMessage);
    return { matchedPids: [], exitedPids: [], forcedPids: [], survivedPids: [] };
  }

  const processLabel = pids.length === 1 ? singularProcessLabel : pluralProcessLabel;
  write(`[stop] stopping ${pids.length} ${processLabel}: ${pids.join(', ')}`);
  for (const pid of pids) signalProcess(pid, 'SIGTERM', kill);

  const survivedTerm = await waitForExit(pids, { kill, now, sleepFn, deadlineMs, pollIntervalMs });
  let forcedPids = [];
  let survivedPids = [];
  if (survivedTerm.length > 0) {
    write(`[stop] ${processLabel} did not exit on SIGTERM; forcing: ${survivedTerm.join(', ')}`);
    for (const pid of survivedTerm) signalProcess(pid, 'SIGKILL', kill);
    forcedPids = survivedTerm;
    survivedPids = await waitForExit(survivedTerm, {
      kill,
      now,
      sleepFn,
      deadlineMs: forceGraceMs,
      pollIntervalMs,
    });
  }

  if (survivedPids.length > 0) {
    write(`[stop] warning: ${processLabel} still present after SIGKILL (the OS is reaping): ${survivedPids.join(', ')}`);
  } else {
    write(`[stop] ${processLabel} stopped`);
  }
  return {
    matchedPids: pids,
    exitedPids: pids.filter((pid) => !survivedPids.includes(pid)),
    forcedPids,
    survivedPids,
  };
}

export async function stopForegroundDevSupervisors({
  root,
  listPids = listSupervisorPids,
  kill = process.kill,
  write = (line) => process.stdout.write(`${line}\n`),
  now = Date.now,
  sleepFn = sleep,
  deadlineMs = STOP_DEADLINE_MS,
  pollIntervalMs = STOP_POLL_INTERVAL_MS,
  forceGraceMs = FORCE_GRACE_MS,
} = {}) {
  const pids = await listPids(root);
  return stopProcesses({
    pids,
    singularProcessLabel: 'foreground make dev supervisor',
    pluralProcessLabel: 'foreground make dev supervisors',
    emptyMessage: '[stop] no foreground make dev supervisors found',
    kill,
    write,
    now,
    sleepFn,
    deadlineMs,
    pollIntervalMs,
    forceGraceMs,
  });
}

export async function stopDirectDevelopmentProcesses({
  root,
  listPids = listDirectDevelopmentPids,
  kill = process.kill,
  write = (line) => process.stdout.write(`${line}\n`),
  now = Date.now,
  sleepFn = sleep,
  deadlineMs = STOP_DEADLINE_MS,
  pollIntervalMs = STOP_POLL_INTERVAL_MS,
  forceGraceMs = FORCE_GRACE_MS,
} = {}) {
  const pids = await listPids(root);
  return stopProcesses({
    pids,
    singularProcessLabel: 'direct local development process',
    pluralProcessLabel: 'direct local development processes',
    emptyMessage: '[stop] no direct local development processes found',
    kill,
    write,
    now,
    sleepFn,
    deadlineMs,
    pollIntervalMs,
    forceGraceMs,
  });
}

export async function stopDaemonProcesses({
  root,
  listPids = listDaemonPids,
  kill = process.kill,
  write = (line) => process.stdout.write(`${line}\n`),
  now = Date.now,
  sleepFn = sleep,
  deadlineMs = STOP_DEADLINE_MS,
  pollIntervalMs = STOP_POLL_INTERVAL_MS,
  forceGraceMs = FORCE_GRACE_MS,
} = {}) {
  const pids = await listPids(root);
  return stopProcesses({
    pids,
    singularProcessLabel: 'local engine process',
    pluralProcessLabel: 'local engine processes',
    emptyMessage: '[stop] no local engine processes found',
    kill,
    write,
    now,
    sleepFn,
    deadlineMs,
    pollIntervalMs,
    forceGraceMs,
  });
}

export async function stopLocalDevelopment({
  root,
  listSupervisorPidsFn = listSupervisorPids,
  listDirectPids = listDirectDevelopmentPids,
  listDaemonPidsFn = listDaemonPids,
  kill = process.kill,
  write = (line) => process.stdout.write(`${line}\n`),
  now = Date.now,
  sleepFn = sleep,
  deadlineMs = STOP_DEADLINE_MS,
  pollIntervalMs = STOP_POLL_INTERVAL_MS,
  forceGraceMs = FORCE_GRACE_MS,
} = {}) {
  const common = { root, kill, write, now, sleepFn, deadlineMs, pollIntervalMs, forceGraceMs };
  // Order matters. Stop the supervisor first so it cannot respawn or restart a
  // service mid-teardown; let the desktop and API drain (the desktop drains its
  // engine on the way out); then reap any engine the desktop left orphaned.
  const phases = [
    await stopForegroundDevSupervisors({ ...common, listPids: listSupervisorPidsFn }),
    await stopDirectDevelopmentProcesses({ ...common, listPids: listDirectPids }),
    await stopDaemonProcesses({ ...common, listPids: listDaemonPidsFn }),
  ];
  return {
    matchedPids: phases.flatMap((phase) => phase.matchedPids),
    exitedPids: phases.flatMap((phase) => phase.exitedPids),
    forcedPids: phases.flatMap((phase) => phase.forcedPids),
    survivedPids: phases.flatMap((phase) => phase.survivedPids),
  };
}

export function parseArguments(argv) {
  if (argv.length !== 2 || argv[0] !== '--root' || !path.isAbsolute(argv[1])) {
    throw new Error('usage: stop-dev-supervisors.mjs --root ABSOLUTE_PATH');
  }
  return { root: path.resolve(argv[1]) };
}

async function main() {
  const { root } = parseArguments(process.argv.slice(2));
  const result = await stopLocalDevelopment({ root });
  if (result.survivedPids.length > 0) {
    // The command still succeeds so the caller (make stop) proceeds to tear down
    // Docker; a process that outlived SIGKILL is being reaped by the OS.
    process.stdout.write(`[stop] note: ${result.survivedPids.length} process(es) outlived SIGKILL and are being reaped: ${result.survivedPids.join(', ')}\n`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`[stop] ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
