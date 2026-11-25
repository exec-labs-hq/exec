import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import {
  discoverNativeVoiceIntegrationFiles,
  parseShardSpec,
  resolveVoiceIntegrationShard,
} from '../../packages/core/scripts/run-voice-integration-shard.mjs';

const require = createRequire(new URL('../../apps/desktop/package.json', import.meta.url));
const { parse } = require('yaml');
const workflow = () => parse(readFileSync(new URL('../../.github/workflows/voice-audio.yml', import.meta.url), 'utf8'));

test('voice-audio splits lint, engine tests, sharded native loopback, and host recording into parallel cached jobs', () => {
  const ci = workflow();
  assert.deepEqual(Object.keys(ci.on).sort(), ['pull_request', 'workflow_dispatch']);
  assert.deepEqual(ci.permissions, { contents: 'read' });
  assert.equal(Number(ci.env.CARGO_BUILD_JOBS), 4);
  assert.equal(Number(ci.env.RUST_TEST_THREADS), 4);
  assert.doesNotMatch(JSON.stringify(ci), /secrets\.|OPENAI_API_KEY|EXEC_LIVE_SMOKE/);
  assert.doesNotMatch(JSON.stringify(ci), /scripts\/agents\/agent-verify/,
    'CI jobs must run directly rather than serializing on agent-verify machine lock');

  const expectedJobs = ['engine-lint', 'engine-tests', 'voice-integration', 'voice-host-tests'];
  assert.deepEqual(Object.keys(ci.jobs), expectedJobs);

  for (const jobId of expectedJobs) {
    const job = ci.jobs[jobId];
    assert.deepEqual(job['runs-on'], ['self-hosted', 'macOS', 'ARM64', 'exec-ci']);
    assert.ok(job['timeout-minutes'] <= 15, `${jobId} timeout should stay tight (<=15m)`);
    assert.ok(job.steps.some((step) => step.uses === './.github/actions/setup-rust'), `${jobId} must setup-rust`);
    assert.ok(job.steps.some((step) => /\bprepare-rust-cache\.sh\b/.test(String(step.run ?? ''))),
      `${jobId} must prepare isolated per-runner Cargo cache`);
    for (const step of job.steps) {
      assert.doesNotMatch(String(step.run ?? ''), /\bsource\s+<\(/,
        `${jobId}: macOS /bin/bash 3.2 cannot source process substitutions`);
    }
  }

  for (const engineJobId of ['engine-lint', 'engine-tests', 'voice-integration']) {
    const cacheStep = ci.jobs[engineJobId].steps.find((step) => /\bprepare-rust-cache\.sh\b/.test(String(step.run ?? '')));
    assert.equal(cacheStep?.env?.EXEC_CI_CARGO_TARGET, 'engine',
      `${engineJobId} must select the isolated engine Cargo target cache`);
  }

  // Shard matrix check for native loopback integration
  const integration = ci.jobs['voice-integration'];
  assert.equal(integration.strategy['fail-fast'], false);
  assert.deepEqual(integration.strategy.matrix.shard, [1, 2]);
  const shardStep = integration.steps.find((step) => String(step.run ?? '').includes('test:voice-integration:shard'));
  assert.ok(shardStep, 'voice-integration must run sharded script');
  assert.match(shardStep.run, /--shard=\$\{\{ matrix\.shard \}\}\/2/);

  // Engine lint & tests coverage
  const lintRuns = ci.jobs['engine-lint'].steps.map((s) => String(s.run ?? '')).join('\n');
  assert.match(lintRuns, /cargo fmt --all -- --check/);
  assert.match(lintRuns, /cargo clippy --workspace --all-targets --locked -- -D warnings -D clippy::all/);

  const engineTestRuns = ci.jobs['engine-tests'].steps.map((s) => String(s.run ?? '')).join('\n');
  assert.match(engineTestRuns, /cargo test --workspace --locked/);
  assert.match(engineTestRuns, /node --test scripts\/qa\/voice-physical\.test\.mjs/);

  const hostRuns = ci.jobs['voice-host-tests'].steps.map((s) => String(s.run ?? '')).join('\n');
  assert.match(hostRuns, /voice_input::call_record/);
  assert.match(hostRuns, /voice_cues/);
});

test('voice integration shard runner partitions all native integration files disjointly and completely', () => {
  const files = discoverNativeVoiceIntegrationFiles();
  assert.ok(files.includes('test/integration/voicePlayback.native.ts'));
  assert.ok(files.includes('test/integration/capturePark.native.ts'));

  const shard1 = resolveVoiceIntegrationShard(files, '1/2');
  const shard2 = resolveVoiceIntegrationShard(files, '2/2');
  assert.ok(shard1.length >= 1, 'shard 1/2 must receive at least one suite');
  assert.ok(shard2.length >= 1, 'shard 2/2 must receive at least one suite');
  assert.equal(shard1.some((f) => shard2.includes(f)), false, 'shards must be disjoint');
  assert.deepEqual([...shard1, ...shard2].sort(), [...files].sort(), 'union of shards must equal all native suites');

  assert.deepEqual(parseShardSpec('2/4'), { index: 2, total: 4 });
  assert.throws(() => parseShardSpec('0/2'), /Out-of-range/);
  assert.throws(() => parseShardSpec('3/2'), /Out-of-range/);
  assert.throws(() => parseShardSpec('invalid'), /Invalid/);
});

test('the local voice gate runs the real engine integration file and is part of full verification', () => {
  const pkg = JSON.parse(readFileSync(new URL('../../packages/core/package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.scripts['test:voice-integration'], 'tsx --test test/integration/voicePlayback.native.ts test/integration/capturePark.native.ts');
  assert.equal(pkg.scripts['test:voice-integration:shard'], 'node scripts/run-voice-integration-shard.mjs');
  const runner = readFileSync(new URL('./agent-verify', import.meta.url), 'utf8');
  assert.match(runner, /^gate voice-tools\s+node --test scripts\/qa\/voice-physical.test.mjs$/mu);
  assert.match(runner, /^gate voice-recording\s+heavy without_packaging_inputs in_dir apps\/desktop\/src-tauri 'cargo test --locked -p app-native --bin app-native voice_input::call_record'$/mu);
  assert.match(runner, /^gate voice-integration\s+heavy isolated_cargo engine npm --prefix packages\/core run test:voice-integration$/mu);
});
