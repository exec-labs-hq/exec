import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(new URL('../../apps/desktop/package.json', import.meta.url));
const { parse } = require('yaml');
const workflow = () => parse(readFileSync(new URL('../../.github/workflows/voice-audio.yml', import.meta.url), 'utf8'));

test('voice audio integration runs on PRs and manual dispatch without provider credentials', () => {
  const ci = workflow();
  assert.deepEqual(Object.keys(ci.on).sort(), ['pull_request', 'workflow_dispatch']);
  assert.deepEqual(ci.permissions, { contents: 'read' });
  const job = ci.jobs['voice-audio'];
  assert.deepEqual(job['runs-on'], ['self-hosted', 'macOS', 'ARM64', 'exec-ci']);
  assert.ok(job['timeout-minutes'] <= 20);
  assert.ok(job.steps.some(step => step.uses === './.github/actions/setup-rust'));
  const run = job.steps.map(step => String(step.run ?? '')).join('\n');
  assert.match(run, /brew install meson ninja cmake pkgconf/);
  assert.match(run, /npm --prefix packages\/core ci/);
  assert.match(run, /bash scripts\/agents\/agent-verify --only engine-fmt,engine-test,engine-clippy,voice-integration,voice-recording,voice-tools/);
  assert.doesNotMatch(JSON.stringify(ci), /secrets\.|OPENAI_API_KEY|EXEC_LIVE_SMOKE/);
});

test('the local voice gate runs the real engine integration file and is part of full verification', () => {
  const pkg = JSON.parse(readFileSync(new URL('../../packages/core/package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.scripts['test:voice-integration'], 'tsx --test test/integration/voicePlayback.native.ts test/integration/capturePark.native.ts');
  const runner = readFileSync(new URL('./agent-verify', import.meta.url), 'utf8');
  assert.match(runner, /^gate voice-tools\s+node --test scripts\/qa\/voice-physical.test.mjs$/mu);
  assert.match(runner, /^gate voice-recording\s+heavy without_packaging_inputs in_dir apps\/desktop\/src-tauri 'cargo test --locked -p app-native --bin app-native voice_input::call_record'$/mu);
  assert.match(runner, /^gate voice-integration\s+heavy npm --prefix packages\/core run test:voice-integration$/mu);
});
