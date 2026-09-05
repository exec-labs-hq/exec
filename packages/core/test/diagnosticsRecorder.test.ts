import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { DiagnosticRecorder, redactDiagnosticText, StderrTail } from '../src/diagnostics/recorder.js';

test('child failure records retain a bounded redacted stderr tail', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'exec-diagnostics-'));
  try {
    const recorder = new DiagnosticRecorder({
      directory,
      serviceName: 'exec.harness-host',
      runtime: 'core',
      build: { app_version: 'test', commit_sha: 'test', channel: 'development' },
    });
    const tail = new StderrTail('/Users/alice/private-worktree');
    for (let index = 0; index < 16; index += 1) tail.push(`discarded-${index}`);
    tail.push('Authorization: Bearer sk-secret-value /Users/alice/private-worktree/src/index.ts');
    for (let index = 0; index < 63; index += 1) tail.push(`line-${index}`);
    recorder.childStarted('codex', 42);
    recorder.childExited({ childName: 'codex', exitCode: 1, signal: null, stderrTail: tail.snapshot() });
    await recorder.close();

    const files = (await readdir(directory)).filter((name) => name.endsWith('.jsonl'));
    assert.equal(files.length, 1);
    const events = (await readFile(join(directory, files[0]!), 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    const exited = events.find((event) => event.kind === 'child.exited');
    assert.ok(exited);
    const attributes = exited.attributes as Record<string, unknown>;
    const stderrTail = attributes.stderr_tail as string[];
    assert.equal(attributes.abnormal, true);
    assert.equal(stderrTail.length, 64);
    assert.equal(stderrTail.some((line) => line.includes('sk-secret-value')), false);
    assert.equal(stderrTail.some((line) => line.includes('/Users/alice/private-worktree')), false);
    assert.equal(events.every((event) => typeof event.sequence === 'number'), true);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('diagnostic redaction bounds bytes and rewrites workspace and home paths', () => {
  const value = redactDiagnosticText(
    `password=correct-horse-battery-staple /Users/alice/private-worktree ${'x'.repeat(1_000)}`,
    '/Users/alice/private-worktree',
  );
  assert.equal(value.includes('correct-horse-battery-staple'), false);
  assert.equal(value.includes('/Users/alice/private-worktree'), false);
  assert.equal(Buffer.byteLength(value) <= 512, true);
});

test('overflow is bounded, reported by a retained record, and never blocks shutdown', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'exec-diagnostics-overflow-'));
  try {
    const recorder = new DiagnosticRecorder({
      directory,
      serviceName: 'exec.harness-host',
      runtime: 'core',
      build: { app_version: 'test', commit_sha: 'test', channel: 'development' },
    });
    for (let index = 0; index < 300; index += 1) recorder.childStarted('codex', index + 1);
    await recorder.close();

    const file = (await readdir(directory)).find((name) => name.endsWith('.jsonl'));
    assert.ok(file);
    const events = (await readFile(join(directory, file), 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    const shutdown = events.at(-1)!;
    assert.equal(shutdown.kind, 'recorder.lifecycle');
    assert.equal((shutdown.attributes as Record<string, unknown>).state, 'shutdown');
    assert.equal(events.some((event) => (event.dropped_since_last as number) > 0), true);
    assert.equal(events.length <= 256, true);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('unavailable diagnostics storage is a bounded no-op', async () => {
  const root = await mkdtemp(join(tmpdir(), 'exec-diagnostics-failure-'));
  const file = join(root, 'not-a-directory');
  try {
    await writeFile(file, 'not a directory');
    const recorder = new DiagnosticRecorder({
      directory: file,
      serviceName: 'exec.harness-host',
      runtime: 'core',
      build: { app_version: 'test', commit_sha: 'test', channel: 'development' },
    });
    recorder.childExited({ childName: 'codex', exitCode: 1, signal: null, stderrTail: ['fatal'] });
    await recorder.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('session-operation outcomes persist only allowlisted diagnostic facts', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'exec-diagnostics-session-operation-'));
  try {
    const recorder = new DiagnosticRecorder({
      directory,
      serviceName: 'exec.harness-host',
      runtime: 'core',
      build: { app_version: 'test', commit_sha: 'test', channel: 'development' },
    });
    recorder.sessionOperation({
      operation: 'session.resume',
      outcomeCode: 'identity_conflict',
      requestId: 'r42',
      durationMs: 17,
    });
    await recorder.close();

    const file = (await readdir(directory)).find((name) => name.endsWith('.jsonl'));
    assert.ok(file);
    const events = (await readFile(join(directory, file), 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    const outcome = events.find((event) => event.kind === 'harness.session_operation');
    assert.ok(outcome);
    assert.deepEqual(outcome.correlation, { request_id: 'r42' });
    assert.deepEqual(outcome.attributes, {
      operation: 'session.resume',
      outcome_code: 'identity_conflict',
      duration_ms: 17,
    });
    assert.equal(JSON.stringify(outcome).includes('sessionId'), false);
    assert.equal(JSON.stringify(outcome).includes('worktreePath'), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
