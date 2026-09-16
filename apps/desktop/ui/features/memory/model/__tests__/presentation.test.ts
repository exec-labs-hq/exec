import { expect, test } from 'vitest';

import {
  compactScope,
  formatBytes,
  kindBadge,
  kindLabel,
  sourceLabel,
  statusCopy,
} from '../presentation.js';

test('memory presentation helpers preserve labels, scopes, and compact sizes', () => {
  expect(kindBadge('trace')).toBe('neutral');
  expect(kindBadge('fact')).toBe('blue');
  expect(kindBadge('episode')).toBe('green');
  expect(kindBadge('standing_context')).toBe('purple');
  expect(kindLabel('standing_context')).toBe('Standing');
  expect(formatBytes(1023)).toBe('1023 B');
  expect(formatBytes(1024)).toBe('1.0 KB');
  expect(formatBytes(1024 * 1024)).toBe('1.00 MB');
  expect(statusCopy('ready')).toBe('Local memory ready');
  expect(statusCopy('disabled')).toBe('Local memory is off');
  expect(statusCopy('error')).toBe('Local memory unavailable');
});

test('memory source labels retain the source identifier when available', () => {
  const base = {
    id: 'memory_1', kind: 'fact' as const, text: 'Remember this',
    source: { kind: 'user' as const },
    scope: { kind: 'user' as const, userId: 'local-user' },
    entities: [], tags: [], refs: [], provenance: {},
  };
  expect(compactScope(base)).toBe('user');
  expect(sourceLabel(base)).toBe('user');
  expect(sourceLabel({ ...base, source: { kind: 'tool', id: 'tool_1' } })).toBe('tool:tool_1');
});
