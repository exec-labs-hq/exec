import assert from 'node:assert/strict';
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
