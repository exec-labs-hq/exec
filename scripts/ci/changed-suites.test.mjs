import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { changedFiles, globToRegExp, suiteNeedsRun } from './changed-suites.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const config = JSON.parse(readFileSync(path.join(root, 'scripts/ci/ci-paths.json'), 'utf8'));
const needs = (suite, ...files) => suiteNeedsRun(files, config, suite);

test('globs: ** crosses directories, * and ? stay in one segment, dots are literal', () => {
  assert.ok(globToRegExp('docs/**').test('docs/a/b.md'));
  assert.ok(globToRegExp('**/*.go').test('main.go'));
  assert.ok(globToRegExp('**/*.go').test('services/api/x/y.go'));
  assert.ok(!globToRegExp('*.md').test('docs/a.md'));
  assert.ok(!globToRegExp('README.md').test('READMEXmd'));
  assert.ok(globToRegExp('a?c').test('abc') && !globToRegExp('a?c').test('a/c'));
});

test('docs, community files, Go code, cache-cleanup scripts, and other workflows never wake a Mac', () => {
  for (const suite of Object.keys(config.suites)) {
    assert.equal(needs(suite, 'docs/architecture/testing.md', 'docs/readme/README.ja.md', 'README.md', 'services/api/internal/db/pool.go',
      '.github/workflows/api.yml', '.github/CODEOWNERS', 'scripts/ci/cache-eviction-plan.mjs',
      'scripts/ci/prune-gh-caches.mjs', 'scripts/ci/prune-gh-caches.test.mjs'), false, suite);
  }
});

test('a suite runs for its own workflow, shared actions and CI scripts', () => {
  assert.equal(needs('studio', '.github/workflows/studio.yml'), true);
  assert.equal(needs('studio', '.github/workflows/voice-audio.yml'), false);
  assert.equal(needs('voice-audio', '.github/actions/setup-rust/action.yml'), true);
  assert.equal(needs('editor', 'scripts/ci/changed-suites.mjs'), true);
});

test('files the Rust tests read from other directories are never ignored', () => {
  for (const file of ['docs/contracts/orchestration-vectors/a.json', 'apps/desktop/e2e/contracts/dto-goldens.json',
    'services/api/internal/http/auth-completion/exec-icon.png', 'apps/desktop/ui/features/loops/screens/TeamLoops.tsx']) {
    assert.equal(needs('desktop-rust', file), true, file);
  }
});

test('voice-audio ignores UI, Studio and Editor but still runs for the engine and the host', () => {
  assert.equal(needs('voice-audio', 'apps/desktop/ui/app/App.tsx', 'packages/studio/src/a.ts', 'packages/editor/src/b.ts'), false);
  assert.equal(needs('voice-audio', 'packages/engine/execd/src/lib.rs'), true);
  assert.equal(needs('voice-audio', 'apps/desktop/src-tauri/src/voice_cues.rs'), true);
  assert.equal(needs('voice-audio', 'packages/core/src/a.ts'), true);
});

test('unknown paths and an empty list of dependencies fail safe', () => {
  assert.equal(needs('studio', 'brand-new-top-level-dir/file'), true);
  assert.equal(needs('studio', 'docs/architecture/a.md', 'packages/studio/x.ts'), true);
  assert.equal(needs('studio'), false);
  assert.throws(() => needs('nope', 'a'), /unknown suite/);
});

function repo() {
  const dir = mkdtempSync(path.join(tmpdir(), 'changed-suites-'));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args],
    { cwd: dir, encoding: 'utf8' }).trim();
  const commit = (file, message) => {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), `${message}\n`);
    git('add', '-A');
    git('commit', '-qm', message);
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q', '-b', 'main');
  return { dir, git, commit };
}

function run(dir, env, suite = 'studio') {
  const out = path.join(dir, 'github-output');
  writeFileSync(out, '');
  const result = spawnSync('node', [path.join(root, 'scripts/ci/changed-suites.mjs'), suite], {
    cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH, GITHUB_OUTPUT: out, ...env },
  });
  assert.equal(result.status, 0, result.stderr);
  return readFileSync(out, 'utf8').trim();
}

test('main() writes run=<bool> to GITHUB_OUTPUT, runs everything it cannot diff, and rejects an unknown suite', () => {
  const { dir } = repo();
  try {
    assert.equal(run(dir, { GITHUB_EVENT_NAME: 'schedule' }), 'run=true');
    assert.equal(run(dir, { GITHUB_EVENT_NAME: 'workflow_dispatch' }), 'run=true');
    assert.equal(run(dir, { GITHUB_EVENT_NAME: 'push', BEFORE_SHA: '0'.repeat(40) }), 'run=true');
    assert.equal(run(dir, { GITHUB_EVENT_NAME: 'push', BEFORE_SHA: '--upload-pack=evil' }), 'run=true');
    const unknown = spawnSync('node', [path.join(root, 'scripts/ci/changed-suites.mjs'), 'nope'], { encoding: 'utf8' });
    assert.notEqual(unknown.status, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a pull request is its merge commit against the base, listing both sides of a rename', () => {
  const { dir, git, commit } = repo();
  try {
    commit('docs/architecture/a.md', 'base');
    git('checkout', '-q', '-b', 'topic');
    commit('docs/architecture/b.md', 'topic change');
    git('checkout', '-q', 'main');
    commit('README.md', 'base moves on');
    git('merge', '-q', '--no-ff', '-m', 'merge', 'topic');
    const env = { GITHUB_EVENT_NAME: 'pull_request' };
    assert.deepEqual(changedFiles(env, dir), ['docs/architecture/b.md']);
    assert.equal(run(dir, env), 'run=false');
    mkdirSync(path.join(dir, 'apps'));
    git('mv', 'docs/architecture/b.md', 'apps/moved.md');
    git('commit', '-qm', 'move');
    assert.equal(changedFiles(env, dir), null, 'a non-merge HEAD cannot be diffed against a base');
    assert.equal(run(dir, env), 'run=true');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a push is the diff since the previous main, and a code change runs the suite', () => {
  const { dir, commit } = repo();
  try {
    const before = commit('docs/architecture/a.md', 'one');
    commit('docs/architecture/b.md', 'two');
    const env = { GITHUB_EVENT_NAME: 'push', BEFORE_SHA: before };
    assert.deepEqual(changedFiles(env, dir), ['docs/architecture/b.md']);
    assert.equal(run(dir, env), 'run=false');
    commit('packages/studio/src/a.ts', 'three');
    assert.equal(run(dir, env), 'run=true');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('changedFiles returns null (run everything) for events it cannot diff', () => {
  assert.equal(changedFiles({ GITHUB_EVENT_NAME: 'schedule' }, root), null);
  assert.equal(changedFiles({ GITHUB_EVENT_NAME: 'push', BEFORE_SHA: '' }, root), null);
  assert.equal(changedFiles({ GITHUB_EVENT_NAME: 'push', BEFORE_SHA: 'main' }, root), null);
});
