import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openAcpConnection } from '../src/harness-host/packs/acp/acpSessionSetup.js';
import { reviewRequest } from './support/acpReviewFixtures.js';

test('REV-026 unexpected physical child exit removes its config overlay exactly once', { timeout: 3000 }, async () => {
  const temp = mkdtempSync(join(tmpdir(), 'exec-overlay-review-'));
  const script = join(temp, 'server.mjs');
  const overlay = join(temp, 'session.yaml');
  writeFileSync(script, `
    import readline from 'node:readline';
    readline.createInterface({ input: process.stdin }).on('line', (line) => {
      const msg = JSON.parse(line);
      if (msg.method === 'initialize') {
        process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:msg.id,result:{protocolVersion:1}})+'\\n');
        setTimeout(() => process.exit(3), 60);
      }
    });
  `);
  let cleanups = 0;
  let notifyCleanup!: () => void;
  const cleaned = new Promise<void>((resolve) => { notifyCleanup = resolve; });
  const connection = await openAcpConnection({
    command: process.execPath, args: [script], logTag: 'overlay-review',
    request: { ...reviewRequest, worktreePath: temp }, exitRequired: false,
    callbacks: { onClosed: () => undefined, onSessionUpdate: () => undefined,
      onPermissionRequest: async () => ({ outcome: { outcome: 'cancelled' } }),
    },
    dialect: { resolveChildEnvironment: () => {
      writeFileSync(overlay, 'agent: {}');
      return { cleanup: () => { cleanups += 1; rmSync(overlay, { force: true }); notifyCleanup(); } };
    } },
  });
  try {
    assert.equal(existsSync(overlay), true);
    await cleaned;
    assert.equal(existsSync(overlay), false, 'crashed child left its session overlay');
    assert.equal(cleanups, 1);
    await connection.close();
    assert.equal(cleanups, 1);
  } finally { await connection.close(); rmSync(temp, { recursive: true, force: true }); }
});

test('REV-026 child exit cleanup waits through a live-process IO error and runs only once', async () => {
  const { finiteChild } = await import('./canvasChildExitFixture.js');
  const { AcpChildProcess } = await import('../src/harness-host/transport/acpChildProcess.js');
  const child = finiteChild();
  let cleanups = 0;
  const owner = new AcpChildProcess({ command: 'test-agent', args: [], cwd: '/tmp', logTag: 'exit-review',
    spawnFn: () => child as never, log: () => undefined,
    onExit: () => { cleanups += 1; },
  });
  child.emit('error', new Error('IO failure while child still lives'));
  await owner.closed;
  assert.equal(cleanups, 0, 'logical errors must not remove a live process config');
  child.stop();
  assert.equal(cleanups, 1);
  child.emit('exit', 0, null);
  assert.equal(cleanups, 1);
});

test('REV-026 SDK EOF closes a still-live child before removing its config overlay', { timeout: 4000 }, async () => {
  const temp = mkdtempSync(join(tmpdir(), 'exec-eof-review-'));
  const script = join(temp, 'server.mjs');
  const overlay = join(temp, 'session.yaml');
  writeFileSync(script, `
    import readline from 'node:readline';
    setInterval(() => {}, 1000);
    process.on('SIGTERM', () => {});
    readline.createInterface({ input: process.stdin }).on('line', (line) => {
      const msg = JSON.parse(line);
      if (msg.method === 'initialize') {
        process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:msg.id,result:{protocolVersion:1}})+'\\n');
        setTimeout(() => process.stdout.end(), 40);
      }
    });
  `);
  let notifyClosed!: () => void;
  const closed = new Promise<void>((resolve) => { notifyClosed = resolve; });
  let notifyCleanup!: () => void;
  const cleaned = new Promise<void>((resolve) => { notifyCleanup = resolve; });
  const connection = await openAcpConnection({ command: process.execPath, args: [script], logTag: 'eof-review',
    request: { ...reviewRequest, worktreePath: temp }, exitRequired: false,
    callbacks: { onClosed: notifyClosed, onSessionUpdate: () => undefined,
      onPermissionRequest: async () => ({ outcome: { outcome: 'cancelled' } }),
    }, dialect: { resolveChildEnvironment: () => {
      writeFileSync(overlay, 'agent: {}');
      return { cleanup: () => { rmSync(overlay, { force: true }); notifyCleanup(); } };
    } },
  });
  try {
    await closed;
    assert.equal(existsSync(overlay), true, 'SDK EOF is not proof of physical exit');
    await cleaned;
    assert.equal(existsSync(overlay), false, 'EOF child was not physically closed');
  } finally { await connection.close(); rmSync(temp, { recursive: true, force: true }); }
});
