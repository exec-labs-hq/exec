/**
 * Real end-to-end integration test: spawns the ACTUAL `voxm` binary (built by
 * `make memory-engine` / `npm run memory:build`) through `VoxmClient`, no
 * fakes on either side. Skips gracefully if the binary hasn't been built yet
 * (e.g. a JS-only CI lane) — the fake-process tests in `voxmClient.test.ts`
 * cover the protocol contract either way.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VoxmClient } from '../src/memory/voxmClient.js';

test('VoxmClient talks to the real voxm binary end to end', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'voxm-it-'));
  const client = new VoxmClient({ dataDir: dir, devPlaintext: true });
  if (!client.available) {
    t.skip('voxm binary not built — run `make memory-engine` first');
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
