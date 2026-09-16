import { afterEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ invokeAcceptedCommand: vi.fn() }));

vi.mock('../acceptance.js', () => ({ invokeAcceptedCommand: mocks.invokeAcceptedCommand }));

afterEach(() => {
  vi.clearAllMocks();
  vi.resetModules();
});

test('memory wrappers preserve every command and payload shape', async () => {
  mocks.invokeAcceptedCommand.mockResolvedValue(undefined);
  const memory = await import('../memory.js');
  const node = { kind: 'fact', text: 'Remember this' };
  const edges = [{ type: 'related_to', target: 'memory_2' }];

  await memory.memorySearch('release status', 'fact');
  await memory.memoryGet('memory_1');
  await memory.memoryList({ kinds: ['fact'] }, 20, 'cursor_1');
  await memory.memoryCreate(node, edges);
  await memory.memoryUpdate('memory_1', { text: 'Updated' });
  await memory.memoryDelete('memory_1');
  await memory.memoryPin('memory_1', true);
  await memory.memoryForget('memory_1');
  await memory.memoryGetStats();

  expect(mocks.invokeAcceptedCommand.mock.calls).toEqual([
    ['memory_search', { query: 'release status', kind: 'fact' }],
    ['memory_get', { id: 'memory_1' }],
    ['memory_list', { filters: { kinds: ['fact'] }, limit: 20, cursor: 'cursor_1' }],
    ['memory_create', { node, edges }],
    ['memory_update', { id: 'memory_1', patch: { text: 'Updated' } }],
    ['memory_delete', { id: 'memory_1' }],
    ['memory_pin', { id: 'memory_1', pinned: true }],
    ['memory_forget', { id: 'memory_1' }],
    ['memory_get_stats'],
  ]);
});
