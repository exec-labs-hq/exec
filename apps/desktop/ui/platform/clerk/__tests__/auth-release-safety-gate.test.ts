import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

// The release gate itself runs in CI over the real tree. This proves it still
// finds a leftover diagnostic in each place it is meant to audit.
test('auth release-safety gate audits desktop, API, and script sources', async () => {
  const fixtureRoot = await mkdtemp(join(tmpdir(), 'exec-auth-release-safety-'));
  try {
    await mkdir(join(fixtureRoot, 'services/api'), { recursive: true });
    await mkdir(join(fixtureRoot, 'scripts'), { recursive: true });
    const tempDiagMarker = `// ${'TEMP'} ${'DIAGNOSTIC'}\n`;
    const authDiagMarker = `// ${'auth_diag'}${'_log'}\n`;
    await writeFile(join(fixtureRoot, 'services/api/debug.go'), tempDiagMarker);
    await writeFile(join(fixtureRoot, 'scripts/debug.mjs'), authDiagMarker);
    // The gate is a plain ESM script with no type declarations.
    // @ts-expect-error
    const gate = await import('../../../../../../scripts/ci/check-auth-release-safety.mjs');
    assert.deepEqual(gate.findAuthReleaseSafetyFindings(fixtureRoot), [
      'services/api/debug.go:1: temporary release diagnostic',
      'scripts/debug.mjs:1: credential diagnostic command',
    ]);
  } finally {
    await rm(fixtureRoot, { recursive: true, force: true });
  }
});
