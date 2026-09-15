#!/usr/bin/env node
/**
 * Deterministic realtime contract evaluation.
 *
 * This checks properties that can be proven without live hardware or a
 * provider account. It intentionally does not fabricate latency, cost, or
 * dispatch-rate measurements. Those require a recorded physical evaluation
 * and remain pending until the artifact is supplied to a separate runner.
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(new URL('..', import.meta.url).pathname);
const cargo = process.env.CARGO || resolve(process.env.HOME ?? '', '.cargo/bin/cargo');
const rustEnv = {
  ...process.env,
  PATH: `${resolve(process.env.HOME ?? '', '.cargo/bin')}:${process.env.PATH ?? ''}`,
  LIBRARY_PATH: [
    '/Library/Developer/CommandLineTools/usr/lib/clang/21/lib/darwin',
    process.env.LIBRARY_PATH ?? '',
  ].filter(Boolean).join(':'),
};

const checks = [];
const pendingMeasurements = [
  ['voice_to_voice_p95_ms', '<= 800 ms', 'requires physical microphone and provider capture'],
  ['barge_in_p95_ms', '<= 150 ms', 'requires physical playback and microphone capture'],
  ['cost_usd_per_10m', 'configured budget', 'requires reconciled provider billing data'],
  ['semantic_vs_server_vad', 'decision artifact', 'requires comparable recorded sessions'],
];

function run(label, command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? root,
    env: options.env ?? process.env,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
    timeout: options.timeoutMs ?? 120_000,
  });
  const out = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  if (result.status !== 0) {
    process.stderr.write(out);
    throw new Error(`${label} failed with exit ${result.status}`);
  }
  if (options.failOnSkip && /\bskipping:/i.test(out)) {
    process.stderr.write(out);
    throw new Error(`${label} skipped because required perception models are missing`);
  }
}

function cargoTest(manifest, testName, options = {}) {
  if (!existsSync(cargo)) throw new Error(`cargo not found at ${cargo}; set CARGO or install Rust`);
  run(testName, cargo, ['test', '--manifest-path', manifest, testName, '--', '--exact', '--nocapture'], {
    env: rustEnv,
    ...options,
  });
}

function coreTest(pattern, files) {
  run(`core realtime tests: ${pattern}`, process.execPath, [
    '--import', 'tsx', '--test', '--test-name-pattern', pattern, ...files,
  ], {
    cwd: resolve(root, 'packages/core'),
    env: { ...process.env, TMPDIR: '/private/tmp' },
  });
}

function verified(id, target, evidence) {
  checks.push({ id, target, result: 'pass', evidence });
}

cargoTest('packages/engine/Cargo.toml', 'replay_tone_bursts_emit_no_events', { failOnSkip: true });
verified('false_interrupt.tone_events', '0', 'engine replay rejects tone-only speech events');

cargoTest('packages/engine/Cargo.toml', 'loopback_feeds_playback_into_capture');
verified('aec.self_trigger', 'suppressed', 'engine replay verifies AEC attenuation');

coreTest(
  [
    'barge-in flushes playback locally BEFORE cancelling the response',
    'barge-in while idle does not send an invalid provider cancellation',
    'a provider error frame releases deferred work without tearing down the session',
    'start_task dispatches to the supervisor and returns a ticket',
    'a tool call returns a ticket immediately and never the work result',
    'response usage is emitted once with provider token details',
    'final transcript and provider usage retain the active realtime session id',
  ].join('|'),
  ['test/realtimeRuntime.test.ts', 'test/gptRealtimeHost.test.ts', 'test/realtimeVoiceSession.test.ts'],
);
verified('barge_in.control_order', 'flush before provider cancel', 'runtime and host contract tests');
verified('provider_error_recovery', 'session remains live', 'host contract test');
verified('dispatch.ticket_contract', 'immediate ticket', 'runtime contract test');
verified('usage.provider_tokens', 'durable protocol message', 'host and voice-session contract tests');

cargoTest('apps/desktop/src-tauri/Cargo.toml', 'the_usage_outbox_records_drains_and_marks_synced_exactly_once');
verified('usage.outbox', 'idempotent request id', 'desktop SQLite store test');

console.log('\nRealtime Contract Evaluation');
console.log('| Check | Target | Result | Evidence |');
console.log('|---|---|---|---|');
for (const check of checks) {
  console.log(`| ${check.id} | ${check.target} | ${check.result} | ${check.evidence} |`);
}
console.log('\nPhysical Measurements Pending');
console.log('| Metric | Target | Why pending |');
console.log('|---|---|---|');
for (const [id, target, why] of pendingMeasurements) {
  console.log(`| ${id} | ${target} | ${why} |`);
}
