/**
 * The Codex pack against the real `codex` binary.
 *
 * Feature: `planning/features/2026-07-30-harness-host.md` (T4).
 * Verification: *"Recorded protocol fixtures and real CLI manual QA."*
 *
 * `codexPack.test.ts` replays recorded bytes, which proves the mapping. This file
 * proves the layers actually fit: a real child process, real stdio framing, a real
 * handshake in a real git worktree, and a real teardown that leaves nothing behind.
 *
 * It deliberately does **not** run a model turn. A turn costs money, takes tens of
 * seconds, and depends on network and quota, so it belongs in manual QA rather
 * than in a suite that must stay fast and deterministic. Everything up to and
 * including "Codex accepted a task in this worktree" is checked here.
 *
 * Skips when `codex` is absent or not signed in: that is an environment gap, not
 * a regression.
 */

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { CodexAdapter, detectCodex } from '../src/harness-host/packs/codex/index.js';
import type { HarnessEvent } from '../src/harness-host/protocol.js';

function codexInstalled(): boolean {
  return spawnSync('codex', ['--version'], { encoding: 'utf8', timeout: 10_000 }).status === 0;
}

/** A real git repository, because Codex refuses to work outside one. */
function makeWorktree(): string {
  const worktree = mkdtempSync(join(tmpdir(), 'exec-codex-integration-'));
  execFileSync('git', ['init', '-q', worktree]);
  writeFileSync(join(worktree, 'README.md'), 'integration\n');
  execFileSync('git', ['-C', worktree, 'add', '-A']);
  execFileSync('git', [
    '-C',
    worktree,
    '-c',
    'user.email=integration@exec.test',
    '-c',
    'user.name=Exec Integration',
    'commit',
    '-qm',
    'init',
  ]);
  return worktree;
}

function skip(reason: string): void {
  process.stderr.write(`[codex integration] skipped: ${reason}\n`);
}

/**
 * Wait for a condition, bounded.
 *
 * `turn/start` returns a turn id before Codex emits `turn/started`, so asserting
 * on the notification immediately after `send` races the vendor. Polling with a
 * deadline is honest about the asynchrony instead of hiding it behind a fixed
 * sleep that is either flaky or slow.
 */
async function waitFor(predicate: () => boolean, timeoutMs = 10_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return predicate();
}

test('detection matches the Codex actually installed on this machine', async () => {
  if (!codexInstalled()) {
    skip('codex is not installed');
    return;
  }

  const detection = await detectCodex();

  assert.equal(detection.installed, true);
  assert.match(String(detection.version), /^\d+\.\d+\.\d+/);
  assert.ok(detection.codexHome.endsWith('.codex'));
  // Whatever the outcome, detection must never surface a credential.
  assert.doesNotMatch(JSON.stringify(detection), /sk-[A-Za-z0-9]/);
});

test('a real Codex session starts in the worktree, accepts a task, and tears down', async () => {
  if (!codexInstalled()) {
    skip('codex is not installed');
    return;
  }
  const detection = await detectCodex();
  if (!detection.signedIn) {
    skip('codex is not signed in');
    return;
  }

  const worktree = makeWorktree();
  const events: Array<{ sessionId: string | null; event: HarnessEvent }> = [];
  const adapter = new CodexAdapter({
    emit: (sessionId, { event }) => events.push({ sessionId, event }),
  });

  try {
    const ready = await adapter.create({
      bindingGeneration: 1, sessionId: 'integration-1',
      threadId: 'thread-integration',
      worktreePath: worktree,
      // The real app-server must accept the same developer-instruction field
      // used by an Exec Managed chat. No delegation command is issued here.
      delegationEnvironment: {
        capability: 'integration-test-capability',
        daemonEndpoint: '/tmp/execd-integration.sock',
        execctlDirectory: '/tmp/exec-bin',
      },
    });

    // The handshake produced a real vendor thread bound to the real worktree.
    assert.ok(
      typeof ready.session.nativeSessionId === 'string' && ready.session.nativeSessionId.length > 0,
      'Codex must return a thread id',
    );
    assert.equal(ready.session.worktreePath, worktree);
    assert.ok(
      typeof ready.session.modelId === 'string' && ready.session.modelId.length > 0,
      'Codex must report the model it chose',
    );
    assert.ok(ready.models.length > 0, 'the real model catalog must not be empty');
    assert.ok(
      ready.models.some((model) => model.isDefault),
      'Codex must mark a default model',
    );
    assert.deepEqual(ready.commands, [], 'the app-server advertises no commands');

    // `turn/start` returning a turn id is proof Codex accepted the task in this
    // worktree. Wait for the matching `turn/started` notification, then stop the
    // turn rather than run it to completion: a real model turn costs money and
    // takes tens of seconds, so it belongs in manual QA.
    await adapter.send(ready.session, 'Reply with the single word: acknowledged.');
    const sawTurnStart = await waitFor(() =>
      events.some((entry) => entry.event.kind === 'turn' && entry.event.status === 'started'),
    );
    assert.ok(sawTurnStart, `Codex never reported the turn starting: ${JSON.stringify(events)}`);
    await adapter.interrupt(ready.session);
  } finally {
    await adapter.close({
      bindingGeneration: 1, sessionId: 'integration-1',
      nativeSessionId: null,
      worktreePath: worktree,
      modelId: null,
    });
    rmSync(worktree, { recursive: true, force: true });
  }

  // The turn boundary and the working phase are what the ledger and the UI need.
  const kinds = events.map((entry) => entry.event.kind);
  assert.ok(kinds.includes('turn'), `expected a turn boundary, got ${JSON.stringify(kinds)}`);
  assert.ok(
    kinds.includes('phase_changed'),
    `expected a phase change, got ${JSON.stringify(kinds)}`,
  );
  assert.ok(
    events.every((entry) => entry.sessionId === 'integration-1'),
    'every event must be attributed to the session that produced it',
  );
});

/**
 * A missing binary must be a readiness state, never a crash. This is the path a
 * user without Codex installed takes on every Agents page load.
 */
test('a missing executable is reported, not thrown', async () => {
  const adapter = new CodexAdapter({
    emit: () => {},
    executablePath: '/nonexistent/codex-does-not-exist',
  });

  const item = await adapter.detect({});

  assert.equal(item.detected, false);
  assert.equal(item.readiness, 'not_installed');
  assert.match(String(item.readinessDetail), /Install the Codex/);
});

/**
 * A spawn failure arrives asynchronously as a process `error`, not as a throw from
 * the constructor. Without the transport turning that into a rejection, `create`
 * would hang until its request timeout.
 */
test('starting a session with a missing executable fails fast', async () => {
  const worktree = makeWorktree();
  const adapter = new CodexAdapter({
    emit: () => {},
    executablePath: '/nonexistent/codex-does-not-exist',
  });

  try {
    const error = await adapter
      .create({ bindingGeneration: 1, sessionId: 'missing-1', threadId: 'thread-1', worktreePath: worktree })
      .then(
        () => assert.fail('must reject'),
        (reason: unknown) => reason as Error,
      );

    assert.match(error.message, /Codex|connection/i);
    assert.doesNotMatch(error.message, /ENOENT|spawn/, 'copy must stay user-facing');
  } finally {
    rmSync(worktree, { recursive: true, force: true });
  }
});
