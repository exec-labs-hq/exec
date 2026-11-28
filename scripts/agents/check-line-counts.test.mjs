import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const checker = fileURLToPath(new URL('./check-line-counts.mjs', import.meta.url));

test('checks a source file nested in an untracked directory', () => {
  const root = mkdtempSync(join(tmpdir(), 'exec-line-budget-'));
  try {
    const copiedChecker = join(root, 'scripts/agents/check-line-counts.mjs');
    const source = join(root, 'src/new/deep/file.rs');
    mkdirSync(dirname(copiedChecker), { recursive: true });
    mkdirSync(dirname(source), { recursive: true });
    copyFileSync(checker, copiedChecker);
    writeFileSync(source, 'fn example() {}\n'.repeat(301));
    const init = spawnSync('git', ['init', '-q'], { cwd: root, encoding: 'utf8' });
    assert.equal(init.status, 0, init.stderr);

    const result = spawnSync(process.execPath, [copiedChecker], { cwd: root, encoding: 'utf8' });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /src\/new\/deep\/file\.rs has 301 lines/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('does not budget generator output but still budgets hand-written neighbours', () => {
  const root = mkdtempSync(join(tmpdir(), 'exec-line-budget-generated-'));
  try {
    const copiedChecker = join(root, 'scripts/agents/check-line-counts.mjs');
    mkdirSync(dirname(copiedChecker), { recursive: true });
    mkdirSync(join(root, 'src'), { recursive: true });
    copyFileSync(checker, copiedChecker);
    writeFileSync(join(root, 'src/protocol.generated.ts'), 'export const a = 1;\n'.repeat(301));
    assert.equal(spawnSync('git', ['init', '-q'], { cwd: root }).status, 0);
    const run = () => spawnSync(process.execPath, [copiedChecker], { cwd: root, encoding: 'utf8' });
    assert.equal(run().status, 0);
    writeFileSync(join(root, 'src/protocol.ts'), 'export const b = 2;\n'.repeat(301));
    const denied = run();
    assert.equal(denied.status, 1, denied.stdout + denied.stderr);
    assert.match(denied.stderr, /src\/protocol\.ts has 301 lines/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('exempts only enumerated pinned upstream files, still checks new Studio code', () => {
  const root = mkdtempSync(join(tmpdir(), 'exec-line-budget-fork-'));
  try {
    const copiedChecker = join(root, 'scripts/agents/check-line-counts.mjs');
    const studio = join(root, 'packages/studio');
    mkdirSync(dirname(copiedChecker), { recursive: true });
    mkdirSync(join(studio, 'packages/core/src'), { recursive: true });
    copyFileSync(checker, copiedChecker);
    writeFileSync(join(studio, 'packages/core/src/upstream.ts'), 'export const a = 1;\n'.repeat(301));
    writeFileSync(join(studio, 'fork-files.json'), JSON.stringify({
      upstreamCommit: '1d15d455f2f5d30f8ede05ed6a041c9502ec3e9c',
      files: ['packages/core/src/upstream.ts'],
    }));
    assert.equal(spawnSync('git', ['init', '-q'], { cwd: root }).status, 0);
    const run = () => spawnSync(process.execPath, [copiedChecker], { cwd: root, encoding: 'utf8' });
    const allowed = run();
    assert.equal(allowed.status, 0, allowed.stdout + allowed.stderr);
    writeFileSync(join(studio, 'packages/core/src/new.ts'), 'export const b = 2;\n'.repeat(301));
    const denied = run();
    assert.equal(denied.status, 1, denied.stdout + denied.stderr);
    assert.match(denied.stderr, /new\.ts has 301 lines/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a provenance entry cannot exempt files outside forked packages', () => {
  const root = mkdtempSync(join(tmpdir(), 'exec-line-budget-boundary-'));
  try {
    const copiedChecker = join(root, 'scripts/agents/check-line-counts.mjs');
    const studio = join(root, 'packages/studio');
    mkdirSync(dirname(copiedChecker), { recursive: true });
    mkdirSync(join(studio, 'packages/host/src'), { recursive: true });
    copyFileSync(checker, copiedChecker);
    writeFileSync(join(studio, 'packages/host/src/new.ts'), 'export const b = 2;\n'.repeat(301));
    writeFileSync(join(studio, 'fork-files.json'), JSON.stringify({
      upstreamCommit: '1d15d455f2f5d30f8ede05ed6a041c9502ec3e9c',
      files: ['packages/host/src/new.ts', '../../src/elsewhere.ts'],
    }));
    assert.equal(spawnSync('git', ['init', '-q'], { cwd: root }).status, 0);
    const result = spawnSync(process.execPath, [copiedChecker], { cwd: root, encoding: 'utf8' });
    assert.equal(result.status, 1, result.stdout + result.stderr);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('exempts only sha256-verified packages/editor/vendor files, still checks packages/editor/src', () => {
  const root = mkdtempSync(join(tmpdir(), 'exec-line-budget-video-'));
  try {
    const copiedChecker = join(root, 'scripts/agents/check-line-counts.mjs');
    const video = join(root, 'packages/editor');
    mkdirSync(dirname(copiedChecker), { recursive: true });
    mkdirSync(join(video, 'vendor'), { recursive: true });
    mkdirSync(join(video, 'src'), { recursive: true });
    copyFileSync(checker, copiedChecker);
    const vendoredBody = 'export const v = 1;\n'.repeat(305);
    const vendoredPath = join(video, 'vendor/runtime.js');
    writeFileSync(vendoredPath, vendoredBody);
    const sha256 = createHash('sha256').update(vendoredBody).digest('hex');
    writeFileSync(join(video, 'vendor.lock.json'), JSON.stringify({
      files: [
        { file: 'vendor/runtime.js', source: '@hyperframes/core/dist/r.js', version: '0.9.46', sha256, license: 'Apache-2.0' },
        { file: 'src/authored.ts', source: 'spoof', version: '0.0.0', sha256, license: 'none' },
      ],
    }));
    assert.equal(spawnSync('git', ['init', '-q'], { cwd: root }).status, 0);
    const run = () => spawnSync(process.execPath, [copiedChecker], { cwd: root, encoding: 'utf8' });
    const allowed = run();
    assert.equal(allowed.status, 0, allowed.stdout + allowed.stderr);
    writeFileSync(join(video, 'src/authored.ts'), vendoredBody);
    const denied = run();
    assert.equal(denied.status, 1, denied.stdout + denied.stderr);
    assert.match(denied.stderr, /packages\/editor\/src\/authored\.ts has 305 lines/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('enforces the 300-line budget on Swift and Objective-C source files', () => {
  const root = mkdtempSync(join(tmpdir(), 'exec-line-budget-native-'));
  try {
    const copiedChecker = join(root, 'scripts/agents/check-line-counts.mjs');
    const swiftSource = join(root, 'apps/desktop/native/exec-media/Sources/Oversized.swift');
    const objcSource = join(root, 'scripts/qa/oversized.m');
    mkdirSync(dirname(copiedChecker), { recursive: true });
    mkdirSync(dirname(swiftSource), { recursive: true });
    mkdirSync(dirname(objcSource), { recursive: true });
    copyFileSync(checker, copiedChecker);
    writeFileSync(swiftSource, 'func sample() {}\n'.repeat(300));
    writeFileSync(objcSource, 'void sample(void) {}\n'.repeat(301));
    const init = spawnSync('git', ['init', '-q'], { cwd: root, encoding: 'utf8' });
    assert.equal(init.status, 0, init.stderr);

    const result = spawnSync(process.execPath, [copiedChecker], { cwd: root, encoding: 'utf8' });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /apps\/desktop\/native\/exec-media\/Sources\/Oversized\.swift has 300 lines/u);
    assert.match(result.stderr, /scripts\/qa\/oversized\.m has 301 lines/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
