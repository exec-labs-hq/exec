#!/usr/bin/env node
import path from 'node:path';
import { runBounded } from '../dev/run-bounded.mjs';

const root = path.resolve(import.meta.dirname, '../..');
const checks = [
  ['orchestrator supervision', process.execPath, ['--test', 'scripts/dev/run-bounded.test.mjs'], 30_000],
  ['core process/audio/memory/provider faults', 'npx', ['tsx', '--test', 'test/processSupervisor.test.ts', 'test/engineClient.test.ts', 'test/execmClient.test.ts', 'test/realtimeCredentials.test.ts'], 180_000, 'packages/core'],
  ['desktop finite IPC watchdog', 'npx', ['tsx', '--test', 'test/finite-call.test.ts'], 60_000, 'apps/desktop'],
  ['desktop operation/transport/file faults', 'cargo', ['test'], 300_000, 'apps/desktop/src-tauri'],
  ['audio realtime saturation policy', 'cargo', ['test', '--manifest-path', 'packages/engine/Cargo.toml', 'daemon::tests::realtime_saturation_is_lossy_and_preserves_control_capacity'], 120_000],
  ['audio gated capture fail-closed', 'cargo', ['test', '--manifest-path', 'packages/engine/Cargo.toml', 'detect::tests::gating_without_vad_fails_closed_with_one_warning'], 120_000],
  ['audio stale playback cancellation', 'cargo', ['test', '--manifest-path', 'packages/engine/Cargo.toml', 'decode::tests::stale_queued_job_is_skipped_entirely'], 120_000],
  ['memory daemon/protocol faults', 'cargo', ['test', '--manifest-path', 'packages/memory/Cargo.toml'], 180_000],
  ['API transport/stream faults', 'go', ['test', './...'], 180_000, 'services/api'],
];

for (const [label, command, args, timeoutMs, cwd = '.'] of checks) {
  process.stdout.write(`\n[faults] ${label}\n`);
  const result = await runBounded({ command, args, timeoutMs, cwd: path.join(root, cwd) });
  if (result.code !== 0) process.exit(result.code);
}
process.stdout.write('\n[faults] all cross-layer fault suites passed\n');
