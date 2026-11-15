import { describe, expect, test } from 'vitest';

import { hasIntelligentUi, splitMessage } from '../model/segments.js';

describe('splitMessage', () => {
  test('leaves a message without a view as one prose segment', () => {
    expect(splitMessage('Hello\n\n```ts\nconst a = 1;\n```')).toEqual([{ kind: 'markdown', text: 'Hello\n\n```ts\nconst a = 1;\n```' }]);
    expect(hasIntelligentUi('plain')).toBe(false);
  });

  test('separates prose from a complete view, in order', () => {
    const segments = splitMessage('Intro\n\n```exec-ui\n<text>Hi</text>\n```\n\nOutro');
    expect(segments).toEqual([
      { kind: 'markdown', text: 'Intro\n' },
      { kind: 'view', source: '<text>Hi</text>', complete: true },
      { kind: 'markdown', text: '\nOutro' },
    ]);
  });

  test('marks a view still being written as incomplete', () => {
    expect(splitMessage('Intro\n```exec-ui\n<card>\n  <text>Par')).toEqual([
      { kind: 'markdown', text: 'Intro' },
      { kind: 'view', source: '<card>\n  <text>Par', complete: false },
    ]);
  });

  test('finds several views and tilde fences', () => {
    const kinds = splitMessage('```exec-ui\na\n```\ntext\n~~~exec-ui\nb\n~~~').map((segment) => segment.kind);
    expect(kinds).toEqual(['view', 'markdown', 'view']);
  });

  test('does not treat the format shown inside another code fence as a view', () => {
    const content = '````markdown\n```exec-ui\n<text>demo</text>\n```\n````\nDone';
    expect(splitMessage(content).map((segment) => segment.kind)).toEqual(['markdown']);
  });

  test('needs a closing fence at least as long as the opening one', () => {
    const segments = splitMessage('````exec-ui\n```\nstill inside\n````\nafter');
    expect(segments[0]).toEqual({ kind: 'view', source: '```\nstill inside', complete: true });
  });

  test('accepts an indented fence and extra words after the language', () => {
    expect(splitMessage('  ```exec-ui view\nx\n  ```')[0]).toMatchObject({ kind: 'view', source: 'x', complete: true });
  });
});
