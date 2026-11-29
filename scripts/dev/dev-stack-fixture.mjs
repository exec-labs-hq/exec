import { execFile as execFileCallback, spawn } from 'node:child_process';
import { access, chmod, copyFile, mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFile = promisify(execFileCallback);
export const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const sourceLauncher = path.join(repositoryRoot, 'scripts', 'dev', 'dev-stack.sh');
const sourceBuild = path.join(repositoryRoot, 'scripts', 'dev', 'dev-build.sh');
export const TEST_TIMEOUT_MS = 30_000;

export async function writeExecutable(pathname, source) {
  await writeFile(pathname, source);
  await chmod(pathname, 0o755);
}

export async function createFixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'exec-dev-stack-'));
  const scripts = path.join(root, 'scripts', 'dev');
  const bin = path.join(root, 'bin');
  const launcher = path.join(scripts, 'dev-stack.sh');
  await Promise.all([
    mkdir(scripts, { recursive: true }),
    mkdir(bin, { recursive: true }),
    mkdir(path.join(root, 'services', 'api'), { recursive: true }),
    mkdir(path.join(root, 'apps', 'desktop', 'src-tauri'), { recursive: true }),
    mkdir(path.join(root, 'scripts', 'qa'), { recursive: true }),
  ]);
  await copyFile(sourceLauncher, launcher);
  await copyFile(sourceBuild, path.join(scripts, 'dev-build.sh'));
  await copyFile(path.join(repositoryRoot, 'scripts/qa/qa-build.mjs'), path.join(root, 'scripts/qa/qa-build.mjs'));
  await chmod(launcher, 0o755);
  await writeFile(path.join(root, '.env'), [
    'DATABASE_URL=postgres://exec:secret@127.0.0.1:5433/exec',
    'CLERK_SECRET_KEY=test-secret',
    'VITE_CLERK_PUBLISHABLE_KEY=pk_test_value',
    'EXEC_API_PORT=18080',
  ].join('\n'));
  await writeExecutable(path.join(bin, 'docker'), `#!/bin/sh
set -eu
case "\${1:-}" in
  info) exit 0 ;;
  inspect) printf '%s\\n' healthy ;;
  compose) printf '%s\\n' fake-postgres-container ;;
  *) exit 0 ;;
esac
`);
  await writeExecutable(path.join(bin, 'curl'), `#!/bin/sh
exit "\${CURL_EXIT_CODE:-1}"
`);
  await writeExecutable(path.join(bin, 'node'), `#!/bin/sh
printf 'node log=%s diagnostics=%s args=%s\\n' "\${EXEC_LOG_LEVEL:-}" "\${EXEC_DIAGNOSTIC_LEVEL:-}" "$*"
`);
  await writeExecutable(path.join(bin, 'go'), `#!/bin/sh
printf 'go log=%s diagnostics=%s args=%s\\n' "\${EXEC_LOG_LEVEL:-}" "\${EXEC_DIAGNOSTIC_LEVEL:-}" "$*"
`);
  await writeExecutable(path.join(bin, 'rustc'), '#!/bin/sh\nprintf "rustc 1.99 fixture\\n"\n');
  await writeExecutable(path.join(bin, 'npm'), `#!/bin/sh
case "$*" in
  'run tauri -- dev '*)
    printf 'engine=%s\\n' "\${EXEC_ENGINE_PATH:-}"
    if [ -n "\${DEV_FIXTURE_DESCENDANT:-}" ]; then
      sleep 30 9>&- &
      worker=$!
      printf '%s\\n' "$worker" > "$DEV_FIXTURE_DESCENDANT"
      # The owner check must see the worker after it has exec'd sleep.
      attempts=0
      while [ "$attempts" -lt 50 ]; do
        case "$(ps -p "$worker" -o comm= 2>/dev/null)" in
          sleep|*/sleep) break ;;
        esac
        attempts=$((attempts + 1))
        sleep 0.1
      done
      [ "$attempts" -lt 50 ] || exit 124
    fi
    ;;
esac
if [ "$*" = 'run prepare-execd-dev' ]; then
  printf 'build=%s|%s|%s|%s\\n' "\${CARGO_TARGET_DIR:-}" "\${EXEC_SIDECAR_CARGO_TARGET_DIR:-}" "\${EXEC_ENGINE_CARGO_TARGET_DIR:-}" "\${CARGO_INCREMENTAL:-}"
  if [ -n "\${HOLD_BUILD_READY:-}" ]; then
    touch "$HOLD_BUILD_READY"
    attempts=0
    until [ -e "$HOLD_BUILD_RELEASE" ]; do
      [ "$attempts" -lt 300 ] || exit 124
      attempts=$((attempts + 1))
      sleep 0.1
    done
  fi
fi
printf 'npm log=%s diagnostics=%s args=%s\\n' "\${EXEC_LOG_LEVEL:-}" "\${EXEC_DIAGNOSTIC_LEVEL:-}" "$*"
`);
  return { bin, launcher, root };
}

function fixtureEnvironment(fixture, environment) {
  return {
    ...process.env, CARGO_TARGET_DIR: '', CARGO_BUILD_TARGET_DIR: '', CARGO_BUILD_BUILD_DIR: '',
    EXEC_SIDECAR_CARGO_TARGET_DIR: '', EXEC_ENGINE_CARGO_TARGET_DIR: '', EXEC_ISOLATED_QA: '',
    ...environment, PATH: `${fixture.bin}:${process.env.PATH}`,
  };
}

export async function runFixture(fixture, mode, environment = {}) {
  return execFile('bash', [fixture.launcher, mode], {
    cwd: fixture.root,
    env: fixtureEnvironment(fixture, environment),
    timeout: TEST_TIMEOUT_MS,
  });
}

export function runDetachedDesktop(fixture, environment) {
  return new Promise((resolve, reject) => {
    const child = spawn('bash', [fixture.launcher, 'desktop'], {
      cwd: fixture.root,
      env: fixtureEnvironment(fixture, environment),
      detached: true,
      stdio: 'ignore',
    });
    const timer = setTimeout(() => {
      try { process.kill(-child.pid, 'SIGKILL'); }
      catch (error) { if (error.code !== 'ESRCH') reject(error); }
    }, TEST_TIMEOUT_MS);
    child.once('error', (error) => { clearTimeout(timer); reject(error); });
    child.once('exit', (status, signal) => {
      clearTimeout(timer);
      if (status === 0) resolve(child.pid);
      else reject(new Error('Detached desktop fixture exited with ' + (signal ?? status)));
    });
  });
}

export async function withHeldBuild(fixture, start, runWhileHeld) {
  const ready = path.join(fixture.root, 'build-started');
  const release = path.join(fixture.root, 'build-release');
  let exited = false;
  const first = start({ CURL_EXIT_CODE: '0', HOLD_BUILD_READY: ready, HOLD_BUILD_RELEASE: release })
    .then(() => { exited = true; return null; }, (error) => { exited = true; return error; });
  try {
    const deadline = Date.now() + 15_000;
    while (!(await access(ready).then(() => true, () => false))) {
      if (exited) throw (await first) ?? new Error('Build exited before signaling readiness');
      if (Date.now() >= deadline) throw new Error('Build fixture did not signal readiness');
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    await runWhileHeld();
  } finally {
    await writeFile(release, 'release');
    const error = await first;
    if (error) throw error;
  }
}
