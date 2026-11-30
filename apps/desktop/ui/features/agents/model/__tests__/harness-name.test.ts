import { expect, test } from 'vitest';
import { formatHarnessName, harnessIdForDisplayName } from '../harness-name.js';

test('a display name resolves back to its harness id, ignoring case and padding', () => {
  expect(harnessIdForDisplayName('Codex')).toBe('codex');
  expect(harnessIdForDisplayName(' claude code ')).toBe('claude_code');
  expect(harnessIdForDisplayName(formatHarnessName('opencode'))).toBe('opencode');
  expect(harnessIdForDisplayName('Copilot')).toBe('copilot');
  expect(harnessIdForDisplayName('claude_code')).toBe('claude_code');
});

test('missing or unknown display names resolve to null', () => {
  expect(harnessIdForDisplayName(null)).toBeNull();
  expect(harnessIdForDisplayName('Mystery Agent')).toBeNull();
});
