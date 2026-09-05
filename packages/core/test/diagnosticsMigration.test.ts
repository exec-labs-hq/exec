import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { migrateFatalV0 } from '../src/diagnostics/migration.js';

const goldenDirectory = join(dirname(fileURLToPath(import.meta.url)), 'golden/observability');

test('v0 fatal evidence corpus migrates to a generated v1 event without losing join identity', async () => {
  const fixtures = await Promise.all(
    ['crash-record.v0.json', 'running.v0.json', 'previous-run-unclean.v0.json'].map(async (name) =>
      JSON.parse(await readFile(join(goldenDirectory, name), 'utf8')),
    ),
  );
  const migrated = fixtures.map(migrateFatalV0);

  assert.deepEqual(
    migrated.map((event) => event.kind),
    ['desktop.panic', 'recorder.lifecycle', 'previous_run.unclean'],
  );
  for (const event of migrated) {
    assert.equal(event.schema_version, 1);
    assert.equal(event.resource.runtime, 'desktop');
    assert.equal(event.resource.pid, 4242);
    assert.equal(event.build.channel, 'packaged');
  }
  const previousRun = migrated[2];
  assert.equal(previousRun.kind, 'previous_run.unclean');
  if (previousRun.kind !== 'previous_run.unclean') throw new Error('missing previous-run event');
  assert.equal(previousRun.attributes.classification, 'panic_correlated');
});
