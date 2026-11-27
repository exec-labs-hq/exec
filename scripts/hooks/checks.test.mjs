import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CHECKS } from './checks.mjs';
import { evaluatePrePush } from './pre-push.mjs';
import { runAll, runCheck, selectChecks } from './run.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ids = (files) => selectChecks(files).map((check) => check.id);
const probe = (overrides) => ({
  id: 'probe', match: '.', cwd: '.', command: process.execPath, args: ['-e', ''], ci: null, ...overrides,
});

test('check ids are unique and every working directory exists', () => {
  assert.equal(new Set(CHECKS.map((check) => check.id)).size, CHECKS.length);
  for (const check of CHECKS) assert.ok(existsSync(path.join(ROOT, check.cwd)), `${check.id}: ${check.cwd}`);
});

test('every check that mirrors CI still matches its workflow verbatim', () => {
  for (const check of CHECKS.filter((entry) => entry.ci)) {
    const workflow = readFileSync(path.join(ROOT, '.github/workflows', `${check.ci}.yml`), 'utf8');
    const command = [check.command, ...check.args].join(' ');
    assert.ok(workflow.includes(command), `${check.id}: "${command}" is not in ${check.ci}.yml; update the hook or CI together`);
  }
});

test('every CI lint step has a pre-commit check', () => {
  const required = {
    api: ['gofmt -s -l .', 'go vet ./...', 'golangci-lint'],
    core: ['npm run lint', 'npm run typecheck', 'scripts/metrics/generate.mjs --check', 'scripts/metrics/check-adapters.mjs'],
    'desktop-ui': ['npm run lint', 'npm run typecheck', 'npm run vendor:check'],
    'desktop-e2e': ['npm run lint:e2e', 'npm run typecheck:e2e'],
    studio: ['npm run lint', 'npm run typecheck'],
    'desktop-rust': ['cargo fmt', 'cargo clippy', 'packages/runtime-metrics/Cargo.toml'],
    'voice-audio': ['cargo fmt', 'cargo clippy'],
  };
  for (const [workflow, steps] of Object.entries(required)) {
    const covered = CHECKS.filter((check) => check.ci === workflow).map((check) => [check.command, ...check.args].join(' '));
    for (const step of steps) {
      assert.ok(covered.some((command) => command.includes(step)), `${workflow}: no pre-commit check for "${step}"`);
    }
  }
});

test('staged files select only the services they belong to', () => {
  assert.deepEqual(ids(['README.md']), ['diff-check', 'line-budget']);
  assert.deepEqual(ids(['services/api/internal/db/pool.go']),
    ['diff-check', 'line-budget', 'go-fmt', 'go-vet', 'go-lint']);
  assert.deepEqual(ids(['packages/core/src/diagnostics/contract.schema.json']),
    ['diff-check', 'line-budget', 'core-lint', 'core-typecheck', 'core-protocol', 'core-exec-protocol']);
  assert.ok(ids(['apps/desktop/ui/app/App.tsx']).includes('desktop-lint'));
  assert.ok(!ids(['apps/desktop/ui/app/App.tsx']).includes('core-lint'));
  assert.ok(ids(['apps/desktop/e2e/specs/00-boot-auth-proof.spec.ts']).includes('desktop-e2e-lint'));
  assert.ok(ids(['apps/desktop/e2e/specs/00-boot-auth-proof.spec.ts']).includes('desktop-e2e-typecheck'));
  assert.ok(ids(['apps/desktop/config/vite/studio.ts']).includes('desktop-lint'));
  assert.ok(ids(['apps/desktop/config/vite/studio.ts']).includes('desktop-typecheck'));
  assert.ok(ids(['apps/desktop/src-tauri/Cargo.lock']).includes('desktop-rust-clippy'));
  assert.ok(ids(['packages/studio/packages/core/src/a.ts']).includes('desktop-typecheck'));
  assert.ok(ids(['packages/core/src/harness-host/protocol.ts']).includes('desktop-typecheck'));
  assert.ok(ids(['packages/core/src/exec-ui/resolve.ts']).includes('desktop-typecheck'));
  assert.ok(ids(['packages/editor/src/index.ts']).includes('video-lint'));
  assert.ok(ids(['packages/editor/src/index.ts']).includes('video-typecheck'));
  assert.ok(ids(['packages/editor/src/index.ts']).includes('studio-typecheck'));
  assert.ok(ids(['packages/editor/src/index.ts']).includes('desktop-typecheck'));
  assert.ok(ids(['packages/editor/vendor.lock.json']).includes('video-vendor'));
  assert.ok(ids(['packages/core/src/metrics/catalog.json']).includes('metrics-catalog'));
  assert.ok(ids(['packages/core/src/metrics/catalog.json']).includes('metrics-adapters'));
  assert.ok(ids(['scripts/metrics/check-adapters.mjs']).includes('metrics-contract-test'));
  assert.ok(ids(['packages/runtime-metrics/src/lib.rs']).includes('metrics-rust-fmt'));
  assert.ok(ids(['packages/runtime-metrics/src/lib.rs']).includes('metrics-rust-clippy'));
  assert.ok(ids(['packages/runtime-metrics/src/lib.rs']).includes('metrics-catalog'));
});

test('a deleted Rust file still triggers its checks', () => {
  assert.ok(ids(['apps/desktop/src-tauri/src/removed.rs']).includes('desktop-rust-fmt'));
});

test('--all selects every check and --only narrows it', () => {
  assert.equal(selectChecks([], { all: true }).length, CHECKS.length);
  assert.deepEqual(selectChecks([], { all: true, only: ['go-vet'] }).map((check) => check.id), ['go-vet']);
});

test('a non-zero exit fails the check and keeps its output', async () => {
  const result = await runCheck(probe({ args: ['-e', 'console.error("boom"); process.exit(3)'] }));
  assert.equal(result.ok, false);
  assert.match(result.output, /boom/u);
});

test('failOnOutput fails a tool that reports problems on stdout with exit 0', async () => {
  const dirty = await runCheck(probe({ failOnOutput: true, args: ['-e', 'console.log("bad.go")'] }));
  const clean = await runCheck(probe({ failOnOutput: true }));
  assert.equal(dirty.ok, false);
  assert.equal(clean.ok, true);
});

test('a missing node_modules explains how to fix it instead of failing obscurely', async () => {
  const result = await runCheck(probe({ command: 'npm', cwd: 'scripts/hooks', args: ['run', 'lint'] }));
  assert.equal(result.ok, false);
  assert.match(result.output, /npm ci \(in scripts\/hooks\)/u);
});

test('the pool never exceeds its concurrency bound', async () => {
  const slow = (id) => probe({ id, args: ['-e', 'setTimeout(() => {}, 150)'] });
  const started = Date.now();
  const results = await runAll([slow('a'), slow('b'), slow('c'), slow('d')], 2);
  const elapsed = Date.now() - started;
  assert.ok(results.every((result) => result.ok));
  assert.ok(elapsed >= 280, `four 150ms checks with 2 workers took ${elapsed}ms; the bound was ignored`);
});

test('pre-push blocks direct pushes to main and dev while allowing feature branches', () => {
  const zero = '0000000000000000000000000000000000000000';
  const sha = '4ab7595a850bb1106460a67ad7c038de7e31870a';
  const feature = evaluatePrePush(`refs/heads/feat/voice ${sha} refs/heads/feat/voice ${zero}\n`);
  assert.equal(feature.ok, true);

  for (const branch of ['main', 'dev']) {
    const push = evaluatePrePush(`refs/heads/${branch} ${sha} refs/heads/${branch} ${zero}\n`);
    assert.equal(push.ok, false);
    assert.match(push.message, new RegExp(`protected branch \\(${branch}\\)`, 'u'));
  }
});
