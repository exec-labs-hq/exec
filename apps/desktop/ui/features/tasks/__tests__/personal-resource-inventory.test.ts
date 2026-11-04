import { expect, test, vi } from 'vitest';
import type { PersonalResourceItem, PersonalResourceList } from '../../../platform/tauri/personal-resources.js';
import type { TaskBrowserList } from '../../../platform/tauri/browser-task.js';
import { createPersonalResourceInventory } from '../runtime/personal-resource-inventory.js';

const file = (resourceId: string): PersonalResourceItem => ({ resourceId, kind: 'file', title: 'notes.txt', state: 'saved', version: 'v', claim: null });
const page = (resources: PersonalResourceItem[], nextCursor: string | null = null): PersonalResourceList => ({ threadId: 't', access: 'edit', resources, nextCursor, truncated: false });
const browsers = (taskId = 'c'): TaskBrowserList => ({ threadId: 't', taskId, resources: [{
  resourceId: 'browser:id', kind: 'browser', title: 'Research', state: 'live', url: 'https://example.com',
  source: { threadId: 't', taskId, sourceConversationId: 'c', runId: null, workerId: null, generation: null },
}] });

test('combines every native page and Browser IDs, without carrying addresses into view storage', async () => {
  const list = vi.fn().mockResolvedValueOnce(page([file('a')], 'next')).mockResolvedValueOnce(page([file('b')]));
  const result = await createPersonalResourceInventory({ list, browserList: async () => browsers() }, () => 't', 'c').list();
  expect(result).toMatchObject({ items: [file('a'), file('b'), { resourceId: 'browser:id', kind: 'browser', title: 'Research', state: 'saved', claim: null }], failedKinds: [] });
  expect(list).toHaveBeenNthCalledWith(2, 't', { cursor: 'next' });
  expect(JSON.stringify(result)).not.toContain('https:');
});

test('a failed Browser read is incomplete rather than proof that pages vanished', async () => {
  const result = await createPersonalResourceInventory({ list: async () => page([file('a')]), browserList: async () => { throw new Error('offline'); } }, () => 't', 'c').list();
  expect(result).toMatchObject({ items: [file('a')], failedKinds: ['browser'] });
});

test('foreign Task/browser and foreign file pages are never accepted', async () => {
  const result = await createPersonalResourceInventory({ list: async () => ({ ...page([file('a')]), threadId: 'foreign' }), browserList: async () => browsers('other') }, () => 't', 'c').list();
  expect(result).toMatchObject({ items: [], failedKinds: ['file', 'document', 'artifact', 'canvas', 'browser'] });
});

test('a repeated cursor is bounded and reported as incomplete', async () => {
  const list = vi.fn(async () => page([file('a')], 'same'));
  const result = await createPersonalResourceInventory({ list, browserList: async () => ({ ...browsers(), resources: [] }) }, () => 't', 'c').list();
  expect(list.mock.calls.length).toBeLessThanOrEqual(2);
  expect(result).toMatchObject({ truncated: true });
});
