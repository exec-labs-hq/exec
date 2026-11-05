import { expect, test } from 'vitest';
import { footerMessageId } from '../personal-footer.js';
import type { PersonalContent } from '../personal-types.js';

const msg = (id: string, role: 'user' | 'assistant'): PersonalContent => ({ kind: 'message', id, role, text: id });

test('only the latest assistant reply carries the footer, and only once the agent has stopped', () => {
  const content = [msg('u1', 'user'), msg('a1', 'assistant'), msg('u2', 'user'), msg('a2', 'assistant'), msg('u3', 'user')];
  expect(footerMessageId(content, false)).toBe('a2');
  expect(footerMessageId(content, true)).toBeNull();
  expect(footerMessageId([msg('u1', 'user')], false)).toBeNull();
  expect(footerMessageId([], false)).toBeNull();
});
