import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { HarnessConversationSnapshot } from '../../../../../entities/harness/model/conversation.js';
import { useConversationSync } from '../useConversationSync.js';

const native = vi.hoisted(() => ({ page: vi.fn() }));
vi.mock('../../../../../platform/tauri/harness/snapshots.js', () => ({
  getHarnessConversationPageBefore: native.page,
  getHarnessConversationSnapshot: native.page,
}));
vi.mock('../../../../../platform/tauri/harness/events.js', () => ({
  onHarnessEvent: async () => () => {},
  onHarnessResynchronise: async () => () => {},
  onHarnessPersistenceFailure: async () => () => {},
}));

let root: Root;
let current: ReturnType<typeof useConversationSync>;
function Probe({ id }: { id: string }) {
  current = useConversationSync({ conversationId: id, atLatestRef: useRef(true) });
  return null;
}
const snapshot = (id: string): HarnessConversationSnapshot => ({
  binding: { id, threadId: 'thread', title: 'Chat', harnessId: 'codex',
    nativeSessionId: null, selectedModelId: null, adapterVersion: '1',
    state: 'idle', lastSequence: 0, createdAt: 1, updatedAt: 1 },
  items: [], turns: [], tasks: [],
});
async function render(id = 'chat') {
  await act(async () => { root.render(<Probe id={id} />); });
}
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.resetAllMocks();
  root = createRoot(document.createElement('div'));
});
afterEach(async () => { await act(async () => root.unmount()); });

test('an unavailable conversation has specific copy and completes initial loading', async () => {
  native.page.mockRejectedValue({ code: 'conversation_unavailable', message: 'private diagnostic' });
  await render();
  expect(current.error).toBe('This conversation is no longer available.');
  expect(current.conversationUnavailable).toBe(true);
  expect(current.initialLoading).toBe(false);
});

test('a temporary load failure can retry and clear its error after success', async () => {
  native.page.mockRejectedValueOnce({ code: 'host_unresponsive' }).mockResolvedValue(snapshot('chat'));
  await render();
  expect(current.error).toBeTruthy();
  expect(current.conversationUnavailable).toBe(false);
  await act(async () => current.retryLoad());
  expect(native.page).toHaveBeenCalledTimes(2);
  expect(current.error).toBeNull();
  expect(current.initialLoading).toBe(false);
});

test('a late missing-conversation response cannot mark the next conversation unavailable', async () => {
  let reject!: (error: unknown) => void;
  native.page.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }))
    .mockResolvedValue(snapshot('next'));
  await render();
  await render('next');
  await act(async () => reject({ code: 'conversation_unavailable' }));
  expect(current.error).toBeNull();
  expect(current.conversationUnavailable).toBe(false);
});
