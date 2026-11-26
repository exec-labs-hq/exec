#!/usr/bin/env node
import path from 'node:path';
import { runBounded } from '../dev/run-bounded.mjs';

const root = path.resolve(import.meta.dirname, '../..');
const engineManifest = 'packages/engine/Cargo.toml';
const engineTargetDir = process.env.EXEC_ENGINE_CARGO_TARGET_DIR;
const engineEnv = engineTargetDir
  ? { ...process.env, CARGO_TARGET_DIR: engineTargetDir, CARGO_BUILD_BUILD_DIR: engineTargetDir }
  : process.env;
const checks = [
  ['orchestrator supervision', process.execPath, ['--test', 'scripts/dev/run-bounded.test.mjs'], 30_000],
  ['core process/audio/provider faults', 'npx', ['tsx', '--test', 'test/processSupervisor.test.ts', 'test/engineClient.test.ts', 'test/realtimeCredentials.test.ts'], 180_000, 'packages/core'],
  ['desktop finite IPC watchdog', 'npx', ['vitest', 'run', 'ui/platform/tauri/__tests__/finite-call.test.ts'], 60_000, 'apps/desktop'],
  ['desktop operation/transport/file faults', 'cargo', ['test'], 300_000, 'apps/desktop/src-tauri'],
  ['canvas video export fault matrix and security lints', 'cargo', ['test', '--bins', '--', 'fault_matrix', 'security_lint'], 300_000, 'apps/desktop/src-tauri'],
  ['canvas video audio gateway faults', 'go', ['test', './internal/media/', '-run', 'TestAudioSubmitUpstream|TestAudioMidStream|TestAudioHandlerClientDisconnect'], 120_000, 'services/api'],
  ['audio realtime saturation policy', 'cargo', ['test', '--manifest-path', engineManifest, 'output::tests::realtime_saturation_is_lossy_and_preserves_control_capacity'], 120_000],
  ['audio gated capture fail-closed', 'cargo', ['test', '--manifest-path', engineManifest, 'detect::tests::gating_without_vad_fails_closed_with_one_warning'], 120_000],
  ['audio stale playback cancellation', 'cargo', ['test', '--manifest-path', engineManifest, 'decode::tests::stale_queued_job_is_skipped_entirely'], 120_000],
  ['API transport/stream faults', 'go', ['test', './...'], 180_000, 'services/api'],
];

for (const [label, command, args, timeoutMs, cwd = '.'] of checks) {
  process.stdout.write(`\n[faults] ${label}\n`);
  const env = args.includes(engineManifest) ? engineEnv : process.env;
  const result = await runBounded({ command, args, timeoutMs, cwd: path.join(root, cwd), env });
  if (result.code !== 0) process.exit(result.code);
}
process.stdout.write('\n[faults] all cross-layer fault suites passed\n');
