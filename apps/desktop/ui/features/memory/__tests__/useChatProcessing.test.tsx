import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatProcessing, ChatProcessingState } from '../model/chat-processing.js';
import { useChatProcessing } from '../runtime/useChatProcessing.js';

const mocks = vi.hoisted(() => ({
  getChatProcessing: vi.fn(),
  processTrajectory: vi.fn(),
  skipTrajectory: vi.fn(),
}));
vi.mock('../api/client.js', () => mocks);

function chat(id: string, state: ChatProcessingState, extra: Partial<ChatProcessing> = {}): ChatProcessing {
  return { trajectory_id: id, state, can_process: true, can_skip: false, new_activity: false, ...extra };
}

type Handle = ReturnType<typeof useChatProcessing>;
let handle: Handle;
let host: HTMLDivElement;
let root: Root;

function Probe({ loaded, onSettled }: { loaded: ReadonlyMap<string, ChatProcessing>; onSettled?: (id: string) => void }) {
  handle = useChatProcessing({ loaded, onSettled });
  return <output>{[...loaded.keys()].map((id) => `${id}:${handle.current(id)?.state}`).join(' ')}{handle.error ? ` error:${handle.error}` : ''}</output>;
}

const render = (loaded: ReadonlyMap<string, ChatProcessing>, onSettled?: (id: string) => void) =>
  act(async () => root.render(<Probe loaded={loaded} onSettled={onSettled} />));
const advance = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));
const map = (...chats: ChatProcessing[]) => new Map(chats.map((item) => [item.trajectory_id, item]));

beforeEach(() => {
  vi.useFakeTimers();
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  for (const mock of Object.values(mocks)) mock.mockReset();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

describe('useChatProcessing', () => {
  it('shows what was loaded with the chats without asking again', async () => {
    await render(map(chat('a', 'done'), chat('b', 'needs_you')));
    await advance(30_000);
    expect(host.textContent).toBe('a:done b:needs_you');
    expect(mocks.getChatProcessing).not.toHaveBeenCalled();
  });

  it('follows only the chats that are still moving, and stops once they settle', async () => {
    mocks.getChatProcessing
      .mockResolvedValueOnce([chat('b', 'processing', { can_process: false })])
      .mockResolvedValueOnce([chat('b', 'done')]);
    const onSettled = vi.fn();
    await render(map(chat('a', 'done'), chat('b', 'waiting', { can_process: false })), onSettled);
    await advance(2_000);
    expect(mocks.getChatProcessing).toHaveBeenLastCalledWith(['b']);
    expect(host.textContent).toBe('a:done b:processing');
    expect(onSettled).not.toHaveBeenCalled();
    await advance(2_000);
    expect(host.textContent).toBe('a:done b:done');
    expect(onSettled).toHaveBeenCalledExactlyOnceWith('b');
    await advance(30_000);
    expect(mocks.getChatProcessing).toHaveBeenCalledTimes(2);
  });

  it('asks slowly for chats waiting on the automatic schedule and fast once queued', async () => {
    mocks.getChatProcessing.mockResolvedValue([chat('a', 'waiting')]);
    await render(map(chat('a', 'waiting')));
    await advance(9_999);
    expect(mocks.getChatProcessing).not.toHaveBeenCalled();
    await advance(1);
    expect(mocks.getChatProcessing).toHaveBeenCalledTimes(1);
  });

  it('shows the answer to Process at once, then keeps following the chat', async () => {
    mocks.processTrajectory.mockResolvedValue(chat('a', 'waiting', { can_process: false, can_skip: true }));
    mocks.getChatProcessing.mockResolvedValue([chat('a', 'processing')]);
    await render(map(chat('a', 'skipped')));
    await act(async () => handle.process('a'));
    expect(mocks.processTrajectory).toHaveBeenCalledWith('a');
    expect(host.textContent).toBe('a:waiting');
    await advance(2_000);
    expect(host.textContent).toBe('a:processing');
  });

  it('shows the answer to Skip at once', async () => {
    mocks.skipTrajectory.mockResolvedValue(chat('a', 'skipped'));
    await render(map(chat('a', 'couldnt_finish', { can_skip: true })));
    await act(async () => handle.skip('a'));
    expect(host.textContent).toBe('a:skipped');
  });

  it('prefers a newer load of the chats over an older answer', async () => {
    mocks.processTrajectory.mockResolvedValue(chat('a', 'waiting'));
    const first = map(chat('a', 'skipped'));
    await render(first);
    await act(async () => handle.process('a'));
    expect(host.textContent).toBe('a:waiting');
    await render(map(chat('a', 'done')));
    expect(host.textContent).toBe('a:done');
  });

  it('says plainly when an action fails, keeps the chat as it was, and lets it be dismissed', async () => {
    mocks.processTrajectory.mockRejectedValue(new Error('private detail'));
    await render(map(chat('a', 'skipped')));
    await act(async () => handle.process('a'));
    expect(host.textContent).toBe("a:skipped error:Couldn't start processing. Please try again.");
    await act(async () => handle.clearError());
    expect(host.textContent).toBe('a:skipped');
  });

  it('runs one action at a time', async () => {
    let finish!: (value: ChatProcessing) => void;
    mocks.processTrajectory.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    await render(map(chat('a', 'skipped'), chat('b', 'skipped')));
    await act(async () => { void handle.process('a'); });
    expect(handle.pendingId).toBe('a');
    await act(async () => { void handle.process('a'); void handle.process('b'); });
    expect(mocks.processTrajectory).toHaveBeenCalledTimes(1);
    await act(async () => finish(chat('a', 'waiting')));
    expect(handle.pendingId).toBeNull();
  });

  it('asks about at most one hundred chats at a time', async () => {
    mocks.getChatProcessing.mockResolvedValue([]);
    await render(map(...Array.from({ length: 130 }, (_, index) => chat(`c${String(index).padStart(3, '0')}`, 'waiting', { can_process: false }))));
    await advance(2_000);
    expect(mocks.getChatProcessing.mock.calls[0]![0]).toHaveLength(100);
  });
});
