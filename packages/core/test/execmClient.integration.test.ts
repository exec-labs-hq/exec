/**
 * Real end-to-end integration test: spawns the ACTUAL `execm` binary (built by
 * `make memory-engine` / `npm run memory:build`) through `ExecmClient`, no
 * fakes on either side. Skips gracefully if the binary hasn't been built yet
 * (e.g. a JS-only CI lane) - the fake-process tests in `execmClient.test.ts`
 * cover the protocol contract either way.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ExecmClient } from '../src/memory/execmClient.js';

test('ExecmClient talks to the real execm binary end to end', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'execm-it-'));
  const client = new ExecmClient({ dataDir: dir, devPlaintext: true });
  if (!client.available) {
    t.skip('execm binary not built — run `make memory-engine` first');
    return;
  }
  try {
    await client.start();
    assert.equal(client.ready, true);

    await client.enqueueWrite({
      id: 'w1',
      priority: 'normal',
      node: {
        kind: 'fact',
        text: 'Sam said the payment retry policy is risky',
        source: { kind: 'meeting' },
        scope: { kind: 'user', userId: 'u1' },
        entities: ['Sam'],
        tags: [],
        importance: 0.7,
        refs: [],
        provenance: {},
      },
    });

    const hits = await client.search({ query: 'payment retry policy', limit: 8 });
    assert.equal(hits.length, 1);
    assert.match(hits[0].text, /payment retry/);

    await client.forget(hits[0].id);
    const afterForget = await client.search({ query: 'payment retry policy' });
    assert.equal(afterForget.length, 0);
  } finally {
    await client.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
