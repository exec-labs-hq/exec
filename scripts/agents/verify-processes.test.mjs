import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';

const helper = new URL('./verify-processes.sh', import.meta.url).pathname;

function acquire(root) {
  return spawnSync('bash', ['-s', '--', helper, root], {
    encoding: 'utf8', timeout: 10_000,
    input: 'source "$1"\nTMP_BASE="$2"; LOCK_DIR="$2/exec-agent-verify.lock"; LOG_DIR="$2/agent-verify.fresh"; TIMEOUT=0\nacquire_lock\nreap_stale_logs\n',
  });
}

test('a live gate keeps its target and machine lock after its supervisor exits', () => {
  const root = mkdtempSync(join(tmpdir(), 'exec-verify-orphan-'));
  const gate = spawn('sleep', ['30'], { detached: true, stdio: 'ignore' });
  try {
    const stale = join(root, 'agent-verify.stale');
    const lock = join(root, 'exec-agent-verify.lock');
    const lockOwner = '2147483647';
    assert.ok(gate.pid);
    mkdirSync(join(stale, 'cargo-target'), { recursive: true });
    mkdirSync(lock);
    const start = spawnSync('ps', ['-p', String(gate.pid), '-o', 'lstart='],
      { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C', TZ: 'UTC0' } }).stdout?.trim().replace(/\s+/gu, " ");
    assert.ok(start);
    writeFileSync(join(stale, 'pid'), `${lockOwner}\n`);
    writeFileSync(join(stale, 'gate.tauri-test.pid'), `${gate.pid} ${start}\n`);
    writeFileSync(join(lock, 'pid'), `${lockOwner}\n`);
    writeFileSync(join(lock, 'log-dir'), 'agent-verify.stale');
    assert.equal(acquire(root).status, 3);
    assert.ok(existsSync(join(stale, 'cargo-target')));
    const gateMarker = join(stale, 'gate.tauri-test.pid');
    writeFileSync(gateMarker, `${gate.pid}\n`);
    writeFileSync(`${gateMarker}.owner`, `${lockOwner} Thu Jan  1 00:00:00 1970\n`);
    assert.equal(acquire(root).status, 3);
    for (const marker of [join(stale, 'pid'), join(stale, 'gate.tauri-test.pid'), join(lock, 'pid')]) {
      writeFileSync(marker, `${gate.pid}\n`);
      writeFileSync(`${marker}.owner`, `${gate.pid} Thu Jan  1 00:00:00 1970\n`);
    }
    const recovered = acquire(root);
    assert.equal(recovered.status, 0, recovered.stdout + recovered.stderr);
    assert.equal(existsSync(stale), false);
    assert.doesNotThrow(() => process.kill(gate.pid, 0));
  } finally {
    gate.kill();
    rmSync(root, { recursive: true, force: true });
  }
});

test('a legacy reaper recognizes live modern log and lock owners', () => {
  const root = mkdtempSync(join(tmpdir(), 'exec-verify-legacy-reader-'));
  try {
    const bin = join(root, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'node'), `#!/bin/bash
set -eu
for d in "$TMPDIR"/agent-verify.* "$TMPDIR/exec-agent-verify.lock"; do
  owner="$(cat "$d/pid")"
  kill -0 "$owner"
  [[ "$owner" =~ ^[1-9][0-9]*$ ]]
  read -r detailed_id _ <"$d/pid.owner"
  [[ "$detailed_id" == "$owner" ]]
done
`, { mode: 0o755 });
    const result = spawnSync('bash', [
      new URL('./agent-verify', import.meta.url).pathname, '--only', 'native-inputs',
    ], {
      encoding: 'utf8', timeout: 30_000,
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, TMPDIR: root },
    });
    assert.equal(result.status, 0, result.stdout + result.stderr);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a surviving worker can hold the verification lease independently of PID records', async () => {
  const root = mkdtempSync(join(tmpdir(), 'exec-verify-lease-'));
  const worker = spawn('bash', ['-c', `source "$1"
    exec 8>>"$2/exec-agent-verify.lock.lease"
    if command -v lockf >/dev/null; then lockf -s -t 0 8; else flock -n 8; fi || exit 1
    echo ready
    exec sleep 30
  `, 'lease-test', helper, root], { stdio: ['ignore', 'pipe', 'inherit'] });
  const exited = once(worker, 'exit');
  try {
    const [message] = await once(worker.stdout, 'data', { signal: AbortSignal.timeout(5_000) });
    assert.equal(String(message).trim(), 'ready');
    assert.equal(acquire(root).status, 3);
    worker.kill();
    await exited;
    const recovered = acquire(root);
    assert.equal(recovered.status, 0, recovered.stdout + recovered.stderr);
  } finally {
    worker.kill();
    await exited;
    rmSync(root, { recursive: true, force: true });
  }
});

test('verification exits promptly if its active log directory disappears', { timeout: 45_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'exec-verify-deleted-logs-'));
  const bin = join(root, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'node'), '#!/bin/bash\ntouch "$TMPDIR/ready"\nexec sleep 30\n', { mode: 0o755 });
  const child = spawn('bash', [
    new URL('./agent-verify', import.meta.url).pathname, '--only', 'native-inputs',
  ], {
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, TMPDIR: root, AGENT_VERIFY_TIMEOUT: '30' },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let diagnostics = '';
  child.stderr.on('data', (chunk) => { diagnostics += chunk; });
  const closed = once(child, 'close');
  try {
    const deadline = Date.now() + 20_000;
    while (!existsSync(join(root, 'ready')) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.ok(existsSync(join(root, 'ready')), diagnostics);
    const logs = readdirSync(root).find((name) => name.startsWith('agent-verify.'));
    assert.ok(logs);
    rmSync(join(root, logs), { recursive: true, force: true });
    const [status] = await closed;
    assert.equal(status, 2);
    assert.match(diagnostics, /verification directory disappeared/u);
  } finally {
    child.kill();
    await closed;
    rmSync(root, { recursive: true, force: true });
  }
});
