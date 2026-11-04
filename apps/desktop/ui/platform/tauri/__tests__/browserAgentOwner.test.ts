import { expect, test } from 'vitest';

import { parseAgentBrowserOwner } from '../browser.js';

const owner = { threadId: 't', taskId: 'c', sourceConversationId: 'w', runId: 'r', workerId: null, generation: null };

test('a native page owner keeps only its safe identifiers', () => {
  expect(parseAgentBrowserOwner({ ...owner, workerId: 'k', generation: 2, userId: 'u', token: 'x' })).toEqual({
    ...owner, workerId: 'k', generation: 2,
  });
  expect(parseAgentBrowserOwner({ threadId: 't', taskId: 'c', sourceConversationId: 'w' })).toEqual({
    ...owner, runId: null,
  });
});

test('a malformed owner is absent, never a half-trusted one', () => {
  expect(parseAgentBrowserOwner({ ...owner, taskId: 3 })).toBeUndefined();
  expect(parseAgentBrowserOwner({ ...owner, generation: '1' })).toBeUndefined();
  expect(parseAgentBrowserOwner(null)).toBeUndefined();
  expect(parseAgentBrowserOwner('task')).toBeUndefined();
});
