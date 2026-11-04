import { expect, test } from 'vitest';

import { parseTaskBrowserList, parseTaskBrowserOpen } from '../browser-task.js';

const source = { threadId: 't', taskId: 'c', sourceConversationId: 'w', runId: null, workerId: null, generation: null };
const resource = { resourceId: 'browser:abc', kind: 'browser', title: 'example.test', state: 'saved', url: 'https://example.test/', source };
const tab = { id: 'browser:new', kind: 'browser', title: 'example.test', webviewLabel: 'browser-new', url: 'https://example.test/', agentOwned: false };

test('a list keeps only well formed Browser resources', () => {
  const list = parseTaskBrowserList({ threadId: 't', taskId: 'c', resources: [resource, { ...resource, state: 'gone' }, { ...resource, resourceId: 'file_1' }] });
  expect(list?.resources).toHaveLength(1);
  expect(parseTaskBrowserList({ threadId: 't' })).toBeNull();
});

test('an admission is a tab whose label derives from its id, or it is refused', () => {
  expect(parseTaskBrowserOpen({ type: 'opened', resource, tab })?.type).toBe('opened');
  expect(parseTaskBrowserOpen({ type: 'opened', resource, tab: { ...tab, webviewLabel: 'browser-other' } })).toBeNull();
  expect(parseTaskBrowserOpen({ type: 'opened', resource, tab: { ...tab, agentOwned: 'yes' } })).toBeNull();
});

test('an unavailable page offers only a safe reopen address, never a page', () => {
  expect(parseTaskBrowserOpen({ type: 'unavailable', resourceId: 'browser:abc', message: 'Closed.', reopenUrl: 'https://example.test/' }))
    .toEqual({ type: 'unavailable', resourceId: 'browser:abc', message: 'Closed.', reopenUrl: 'https://example.test/' });
  expect(parseTaskBrowserOpen({ type: 'unavailable', resourceId: 'browser:abc', message: 'Closed.' })?.type).toBe('unavailable');
  expect(parseTaskBrowserOpen({ type: 'other' })).toBeNull();
});
