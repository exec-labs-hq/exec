import assert from 'node:assert/strict';
import test from 'node:test';

import {
  prepareJsonBlock,
  storableToolOutputRelation,
} from '../src/harness-host/transcriptV2.js';

test('generic image and file-read output never becomes a stored artifact', () => {
  const oversizedImage = { data: 'a'.repeat(70 * 1024), mediaType: 'image/png' };
  const prepared = prepareJsonBlock(
    'output',
    'tool.output',
    oversizedImage,
    1,
    0,
    'Output',
    storableToolOutputRelation('Read'),
  );

  assert.equal(prepared.artifact, undefined);
  assert.equal(prepared.block?.storage.kind, 'inline_text');
});
