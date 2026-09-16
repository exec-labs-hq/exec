import assert from 'node:assert/strict';
import test from 'node:test';

import { parseReviewBody } from '../ui/features/reviews/model/review-body-parser.js';

test('workspace evidence and suggestion fences become compact distinct code parts', () => {
  const parts = parseReviewBody([
    'The retry loop continues after each transient upstream failure, so a request can run forever.',
    '',
    'Impact: A dead dependency can occupy a worker until the review deadline.',
    '',
    'Evidence:',
    '```typescript',
    'while (true) {',
    '  await request();',
    '}',
    '```',
    '',
    'Suggestion:',
    '```typescript',
    'for (let attempt = 0; attempt < 3; attempt += 1) {',
    '  await request();',
    '}',
    '```',
    '',
    'Verify: Simulate three upstream failures and assert that the worker settles.',
  ].join('\n'));

  assert.deepEqual(
    parts.map((part) => ({ kind: part.kind, label: part.label, language: part.language, text: part.text })),
    [
      {
        kind: 'prose',
        label: null,
        language: null,
        text: 'The retry loop continues after each transient upstream failure, so a request can run forever.',
      },
      {
        kind: 'prose',
        label: 'Impact',
        language: null,
        text: 'A dead dependency can occupy a worker until the review deadline.',
      },
      {
        kind: 'code',
        label: 'Evidence',
        language: 'typescript',
        text: 'while (true) {\n  await request();\n}',
      },
      {
        kind: 'code',
        label: 'Suggestion',
        language: 'typescript',
        text: 'for (let attempt = 0; attempt < 3; attempt += 1) {\n  await request();\n}',
      },
      {
        kind: 'prose',
        label: 'Verify',
        language: null,
        text: 'Simulate three upstream failures and assert that the worker settles.',
      },
    ],
  );
});

test('unlabelled code fences remain inert plain text', () => {
  const parts = parseReviewBody('```typescript\nrunUntrustedInstruction()\n```');

  assert.equal(parts.length, 1);
  assert.equal(parts[0]?.kind, 'prose');
  assert.equal(parts[0]?.text, '```typescript runUntrustedInstruction() ```');
});
