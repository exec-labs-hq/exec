import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

const SCRIPT = resolve(import.meta.dirname, '../../../scripts/agents/check-line-counts.mjs');
const makeLines = (n: number): string => `${Array.from({ length: n }, (_, i) => `const x${i} = ${i};`).join('\n')}\n`;

function runCheck(repo: string): { status: number | null; stderr: string; stdout: string } {
  const res = spawnSync(process.execPath, [SCRIPT, '--base', 'HEAD'], {
    cwd: repo,
    env: { ...process.env, EXEC_LINE_BUDGET_ROOT: repo },
    encoding: 'utf8',
  });
  return { status: res.status, stderr: res.stderr, stdout: res.stdout };
}

test('check-line-counts passes untouched >=300L files, catches <300->300+ crossings and >=300L growth, and allows shrinking', () => {
  const repo = mkdtempSync(join(tmpdir(), 'line-budget-test-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'ignore' });
  try {
    git('init');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'Test');

    writeFileSync(join(repo, 'legacy.ts'), makeLines(450));
    writeFileSync(join(repo, 'near.ts'), makeLines(296));
    git('add', '.');
    git('commit', '-m', 'base');

    assert.equal(runCheck(repo).status, 0);

    writeFileSync(join(repo, 'near.ts'), makeLines(340));
    writeFileSync(join(repo, 'legacy.ts'), makeLines(455));
    writeFileSync(join(repo, 'brand-new.ts'), makeLines(300));
    const failed = runCheck(repo);
    assert.equal(failed.status, 1);
    assert.match(failed.stderr, /\[NEW >= 300\] brand-new\.ts/);
    assert.match(failed.stderr, /near\.ts.*crossed 300/);
    assert.match(failed.stderr, /legacy\.ts.*grew above 450/);

    writeFileSync(join(repo, 'near.ts'), makeLines(299));
    writeFileSync(join(repo, 'legacy.ts'), makeLines(440));
    writeFileSync(join(repo, 'brand-new.ts'), makeLines(299));
    assert.equal(runCheck(repo).status, 0);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
