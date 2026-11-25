import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const runner = readFileSync(new URL('./agent-verify', import.meta.url), 'utf8');

test('video-perf is opt-in only, heavy, and never part of --with-build or the default gate list', () => {
  assert.match(runner, /if \[\[ "\$ONLY" == \*",video-perf,"\* \]\]; then\n  gate video-perf\s+heavy node scripts\/agents\/video-perf\.mjs/u);
  assert.doesNotMatch(runner, /WITH_BUILD.*video-perf/u);
});

test('native verification prepares runtime inputs and stages exec-media once before scheduling test gates', () => {
  const prepare = runner.indexOf('node scripts/dev/run-bounded.mjs --timeout-ms 60000 -- node packages/studio/packages/host/scripts/bundle.mjs');
  const stageMedia = runner.indexOf('node scripts/dev/run-bounded.mjs --timeout-ms 120000 -- node scripts/build/stage-exec-media.mjs');
  assert.ok(prepare > runner.indexOf('\nacquire_lock\n'), 'preparation must share the machine-wide lock');
  assert.ok(stageMedia > prepare, 'exec-media staging must run after acquiring the lock');
  assert.ok(stageMedia < runner.indexOf('gate tauri-test'), 'native tests only start after exec-media staging');
  assert.ok(stageMedia < runner.indexOf('gate runtime-staging'), 'runtime-staging only starts after exec-media staging');
  assert.match(runner, /if selected tauri-test \|\| selected reliability-faults; then/u);
  assert.match(runner, /if \[ "\$\(uname -s\)" = "Darwin" \] && \{ selected tauri-test \|\| selected reliability-faults \|\| selected runtime-staging \|\| selected video-test; \}; then/u);
});

test('video package verification gates cover typecheck, lint, vendor checksums, tests, and Swift media helper', () => {
  assert.match(runner, /^gate video-typecheck\s+npm --prefix packages\/editor run typecheck$/mu);
  assert.match(runner, /^gate video-lint\s+npm --prefix packages\/editor run lint$/mu);
  assert.match(runner, /^gate video-vendor\s+npm --prefix packages\/editor run vendor:check$/mu);
  assert.match(runner, /^gate video-test\s+heavy npm --prefix packages\/editor test$/mu);
  assert.match(runner, /^gate media-swift-test\s+heavy node scripts\/build\/test-exec-media\.mjs$/mu);
});
