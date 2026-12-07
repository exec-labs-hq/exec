import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { userInfo } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const systemPath = '/usr/bin:/bin:/usr/sbin:/sbin';
const shutdownTimeout = 45_000;
const STDERR_TAIL_BYTES = 4096;

export async function run(binary, args, timeout = 15_000) {
  return execute(binary, args, {
    env: { PATH: systemPath, LC_ALL: 'C' },
    timeout,
    killSignal: 'SIGKILL',
    maxBuffer: 512 * 1024,
  });
}

export async function lsof(args) {
  try {
    return (await run('/usr/sbin/lsof', ['-nP', '-w', ...args], 5_000)).stdout.trim();
  } catch (error) {
    if (error.code === 1 && !error.stdout && !error.stderr) return '';
    throw error;
  }
}

export function startDaemon(executable, root, dataRoot) {
  const home = path.join(root, 'home');
  const username = userInfo().username;
  const child = spawn(executable, [
    '--data-root', dataRoot, '--home-root', home, '--exit-with-parent',
  ], {
    cwd: root,
    detached: true,
    env: {
      HOME: home,
      TMPDIR: path.join(root, 'tmp'),
      EXEC_LOG_DIR: path.join(root, 'logs'),
      DO_NOT_TRACK: '1',
      USER: username,
      LOGNAME: username,
      PATH: systemPath,
      LC_ALL: 'C',
    },
    // stderr is kept (bounded) so a startup failure names its cause instead of only an exit code.
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  const state = { child, executable, exit: null, stderrTail: '' };
  child.stderr.on('data', (chunk) => { state.stderrTail = (state.stderrTail + chunk).slice(-STDERR_TAIL_BYTES); });
  child.once('error', (error) => { state.exit = { error }; });
  child.once('exit', (code, signal) => { state.exit = { code, signal }; });
  return state;
}

/** A one-line cause for a daemon that exited: how it ended, then the tail of what it printed. */
export function describeExit(daemon) {
  const how = daemon.exit?.code ?? daemon.exit?.signal ?? daemon.exit?.error?.code;
  const said = daemon.stderrTail?.trim();
  return said ? `${how}; stderr: ${said}` : `${how}`;
}

export async function waitFor(description, timeout, probe, check = () => {}) {
  const deadline = performance.now() + timeout;
  do {
    check();
    const found = await probe();
    if (found) return found;
    await delay(100);
  } while (performance.now() < deadline);
  throw new Error(`Timed out waiting for ${description}`);
}

export async function ownedChild(daemon, pid, executable) {
  const identity = await lsof(['-a', '-p', String(pid), '-d', 'txt', '-FpRgn']);
  const fields = identity.split('\n');
  return fields.includes(`R${daemon.child.pid}`)
    && fields.includes(`g${daemon.child.pid}`)
    && fields.includes(`n${executable}`);
}

export async function stopDaemon(daemon, clean) {
  const { child } = daemon;
  if (!daemon.exit && child.pid) {
    child.kill('SIGTERM');
    await waitFor('execd to quit', shutdownTimeout, () => daemon.exit);
  }
  if (clean) {
    assert.equal(daemon.exit?.code, 0, 'execd must quit cleanly');
    assert.equal(await lsof(['-g', String(child.pid), '-t']), '', 'execd left a child running');
    daemon.closed = true;
  }
}

export async function emergencyStop(daemon) {
  const pid = daemon.child.pid;
  if (!pid || daemon.closed) return;
  const members = () => lsof(['-g', String(pid), '-t']);
  if (!(await members())) return;
  // detached:true reserves a new process group. Verify its leader, or an
  // executable still running from this app when the leader already exited.
  if (!daemon.exit) {
    const leader = await lsof(['-a', '-p', String(pid), '-d', 'txt', '-FpRgn']);
    const fields = leader.split('\n');
    assert.ok(fields.includes(`R${process.pid}`) && fields.includes(`g${pid}`)
      && fields.includes(`n${daemon.executable}`), 'could not verify smoke execd process group');
  } else {
    const contents = path.dirname(path.dirname(daemon.executable));
    const files = await lsof(['-a', '-g', String(pid), '-d', 'txt', '-Fn']);
    assert.ok(files.split('\n').some((field) => field.startsWith(`n${contents}/`)),
      'could not verify surviving smoke processes');
  }
  try {
    process.kill(-pid, 'SIGKILL');
  } catch (error) {
    if (error.code !== 'ESRCH') throw error;
  }
  await waitFor('smoke process group to exit', 5_000, async () => !(await members()));
}
