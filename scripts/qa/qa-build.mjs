import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, constants, realpathSync } from 'node:fs';
import { lstat, mkdir, open, readFile, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export function qaBuildPaths(repo) {
  const desktop = join(repo, 'apps', 'desktop');
  const native = join(desktop, 'src-tauri');
  const parent = join(native, 'target');
  return {
    desktop,
    native,
    parent,
    target: join(parent, 'qa'),
    staged: join(native, 'binaries', 'qa'),
    lease: join(parent, '.qa-build.lock'),
    groups: join(parent, '.qa-build-groups'),
  };
}

export function qaBuildEnvironment(target, parent = process.env) {
  const env = {
    ...parent,
    EXEC_ISOLATED_QA: '1',
    EXEC_API_BASE_URL: 'http://127.0.0.1:1',
    EXEC_LOCAL_SIGNING_IDENTITY: parent.EXEC_LOCAL_SIGNING_IDENTITY || 'Exec Local QA Code Signing',
    CARGO_TARGET_DIR: target,
    CARGO_BUILD_TARGET_DIR: target,
    CARGO_BUILD_BUILD_DIR: target,
    EXEC_ENGINE_CARGO_TARGET_DIR: target,
    EXEC_SIDECAR_CARGO_TARGET_DIR: target,
    CARGO_INCREMENTAL: '0',
    CARGO_PROFILE_DEV_DEBUG: parent.CARGO_PROFILE_DEV_DEBUG || 'line-tables-only',
    CARGO_PROFILE_DEV_SPLIT_DEBUGINFO: parent.CARGO_PROFILE_DEV_SPLIT_DEBUGINFO || 'off',
  };
  for (const name of Object.keys(env)) {
    if (/(_API_KEY|_SECRET|_PASSWORD|_CREDENTIALS|_TOKEN)$/.test(name) ||
        /^(AWS_|GH_TOKEN$|GITHUB_TOKEN$|DATABASE_URL$)/.test(name)) delete env[name];
  }
  delete env.CARGO_BUILD_TARGET;
  delete env.EXEC_DEV_QA_ATTACH;
  return env;
}

async function requireDirectory(path) {
  const metadata = await lstat(path).catch((error) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (metadata && !metadata.isDirectory()) throw new Error(`Expected an ordinary QA build directory at ${path}`);
}

export async function acquireQaBuildLease(paths) {
  if (process.platform !== 'darwin') throw new Error('Isolated desktop QA requires macOS.');
  for (const directory of [dirname(paths.desktop), paths.desktop, paths.native, paths.parent]) {
    await requireDirectory(directory);
  }
  await mkdir(paths.parent, { recursive: true });
  const file = await open(paths.lease, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
  try {
    if (!(await file.stat()).isFile()) throw new Error('Invalid QA build lock.');
    // lockf acquires on the descriptor shared with this process. The open file
    // handle keeps the lease until the launcher or cleanup command finishes.
    const code = await new Promise((resolve, reject) => {
      const lock = spawn('/usr/bin/lockf', ['-s', '-t', '0', '3'], {
        stdio: ['ignore', 'ignore', 'ignore', file.fd], signal: AbortSignal.timeout(5000),
      });
      lock.once('exit', resolve);
      lock.once('error', reject);
    });
    if (code !== 0) throw new Error('Another isolated QA process owns this checkout’s build.');
    return file;
  } catch (error) {
    await file.close();
    throw error;
  }
}

export function qaGroupAlive(pid, kill = process.kill) {
  try { kill(-pid, 0); return true; }
  catch (error) {
    if (error.code === 'ESRCH') return false;
    if (error.code === 'EPERM') return true;
    throw error;
  }
}

const startTimePattern = /^[A-Z][a-z]{2} [A-Z][a-z]{2} {1,2}\d{1,2} \d{2}:\d{2}:\d{2} \d{4}$/u;
function processStart(pid) {
  try {
    const started = execFileSync('ps', ['-p', String(pid), '-o', 'lstart='], {
      encoding: 'utf8', env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' }, timeout: 1000, maxBuffer: 4096,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return startTimePattern.test(started) ? started : null;
  } catch {
    return null;
  }
}

export function qaGroupStillOwned({ pid, started }) {
  if (!qaGroupAlive(pid)) return false;
  if (started === null) return true;
  const live = processStart(pid);
  return live === null || live === started;
}

export function recordQaGroup(paths, pid) {
  const started = processStart(pid);
  appendFileSync(paths.groups, `${pid}\t${started ?? '-'}\n`, {
    flag: constants.O_CREAT | constants.O_WRONLY | constants.O_APPEND | constants.O_NOFOLLOW,
    mode: 0o600,
  });
  return { pid, started };
}

export async function assertNoOrphanGroups(groups) {
  const file = await open(groups, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch((error) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!file) return;
  try {
    const metadata = await file.stat();
    if (!metadata.isFile() || metadata.size > 128) throw new Error('Invalid QA process ownership record.');
    const owners = (await readFile(file, 'utf8')).trim().split('\n').filter(Boolean).map((line) => {
      const [pid, token = '-', ...extra] = line.split('\t');
      if (!/^[1-9]\d{0,8}$/u.test(pid) || (token !== '-' && !startTimePattern.test(token)) || extra.length) {
        throw new Error('Invalid QA process ownership record.');
      }
      return { pid: Number(pid), started: token === '-' ? null : token };
    });
    if (owners.some(qaGroupStillOwned)) throw new Error('QA build processes are still running or their exit could not be confirmed.');
  } finally {
    await file.close();
  }
}

/** The caller holds the checkout's exclusive QA lease. */
export async function prepareQaBuild(paths) {
  await assertNoOrphanGroups(paths.groups);
  for (const directory of [paths.target, dirname(paths.staged), paths.staged]) {
    await requireDirectory(directory);
  }
  await rm(paths.groups, { force: true });
}

export async function clearQaBuild(paths) {
  await prepareQaBuild(paths);
  await rm(paths.target, { recursive: true, force: true });
  await rm(paths.staged, { recursive: true, force: true });
}

if (process.argv[2] === '--check-groups' && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await assertNoOrphanGroups(qaBuildPaths(process.argv[3]).groups);
}
