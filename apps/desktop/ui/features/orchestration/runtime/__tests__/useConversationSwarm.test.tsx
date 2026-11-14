import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useConversationSwarm } from '../useConversationSwarm.js';

const get = vi.fn();
const set = vi.fn();
vi.mock('../../api/swarm.js', () => ({
  orchestrationGetSwarm: (id: string) => get(id),
  orchestrationSetSwarm: (id: string, enabled: boolean) => set(id, enabled),
}));

type Swarm = ReturnType<typeof useConversationSwarm>;

describe('useConversationSwarm', () => {
  let host: HTMLDivElement;
  let root: Root;
  let latest: Swarm;
  function Probe({ conversationId }: { conversationId: string | null }): null {
    latest = useConversationSwarm(conversationId, "account-a");
    return null;
  }
  const show = async (conversationId: string | null): Promise<void> => {
    await act(async () => root.render(createElement(Probe, { conversationId })));
  };

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    get.mockReset().mockResolvedValue({ enabled: false });
    set.mockReset().mockImplementation(async (_id: string, enabled: boolean) => ({ enabled }));
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it('starts off, and reads the saved switch of an existing chat', async () => {
    await show(null);
    expect(latest.enabled).toBe(false);
    get.mockResolvedValue({ enabled: true });
    await show('chat-1');
    expect(get).toHaveBeenCalledWith('chat-1');
    expect(latest.enabled).toBe(true);
  });

  it('saves a change at once for an existing chat, both ways', async () => {
    await show('chat-1');
    await act(async () => latest.onChange(true));
    expect(set).toHaveBeenLastCalledWith('chat-1', true);
    expect(latest.enabled).toBe(true);
    await act(async () => latest.onChange(false));
    expect(set).toHaveBeenLastCalledWith('chat-1', false);
    expect(latest.enabled).toBe(false);
  });

  it('puts the switch back and says so when saving fails', async () => {
    set.mockRejectedValue(new Error('down'));
    await show('chat-1');
    await act(async () => latest.onChange(true));
    expect(latest.enabled).toBe(false);
    expect(latest.error).toBe('Your choice was not saved. Try again.');
    await act(async () => latest.clearError());
    expect(latest.error).toBeNull();
  });

  it('holds a choice made before the chat exists and saves it when the session is ready', async () => {
    await show(null);
    await act(async () => latest.onChange(true));
    expect(latest.enabled).toBe(true);
    expect(set).not.toHaveBeenCalled();
    await act(async () => { await latest.applyToSession('chat-new'); });
    expect(set).toHaveBeenCalledWith('chat-new', true);
    // The chat now exists and the backend holds the choice, so the prompt box keeps showing it.
    get.mockResolvedValue({ enabled: true });
    await show('chat-new');
    expect(latest.enabled).toBe(true);
  });

  it('saves nothing for a chat that was never switched on', async () => {
    await show(null);
    await act(async () => { await latest.applyToSession('chat-new'); });
    expect(set).not.toHaveBeenCalled();
  });

  it('keeps the captured draft truthful after native save while the first send can still fail', async () => {
    await show(null);
    await act(async () => latest.onChange(true));
    await act(async () => latest.applyToSession('pending-chat'));
    expect(latest.enabled).toBe(true);
    await act(async () => latest.applyToSession('pending-chat'));
    expect(set).toHaveBeenLastCalledWith('pending-chat', true);
  });

  it('saves OFF when the person changes a failed ON draft before retrying the same session', async () => {
    await show(null);
    await act(async () => latest.onChange(true));
    await act(async () => latest.applyToSession('pending-chat'));
    await act(async () => latest.onChange(false));
    await act(async () => latest.applyToSession('pending-chat'));
    expect(set).toHaveBeenLastCalledWith('pending-chat', false);
  });

  it('retires the Home draft only after that exact session accepts its first send', async () => {
    await show(null);
    await act(async () => latest.onChange(true));
    await act(async () => latest.applyToSession('accepted-chat'));
    await act(async () => latest.onSessionAccepted('another-chat'));
    expect(latest.enabled).toBe(true);
    await act(async () => latest.onSessionAccepted('accepted-chat'));
    expect(latest.enabled).toBe(false);
    get.mockResolvedValue({ enabled: true });
    await show('accepted-chat');
    expect(latest.enabled).toBe(true);
  });

  it('ignores an old chat write failure after another chat has loaded ON', async () => {
    let reject!: (error: Error) => void;
    set.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }));
    await show('chat-a');
    await act(async () => latest.onChange(true));
    get.mockResolvedValue({ enabled: true });
    await show('chat-b');
    await act(async () => reject(new Error('Old failure')));
    expect(latest.enabled).toBe(true);
    expect(latest.error).toBeNull();
  });

  it('serializes writes and keeps only the latest desired flip after an older failure', async () => {
    let reject!: (error: Error) => void;
    set.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }));
    await show('chat-a');
    await act(async () => { latest.onChange(true); latest.onChange(false); latest.onChange(true); });
    expect(set).toHaveBeenCalledOnce();
    await act(async () => reject(new Error('First failure')));
    expect(latest.enabled).toBe(true);
    expect(latest.error).toBeNull();
    expect(set.mock.calls).toEqual([['chat-a', true], ['chat-a', true]]);
  });

  it('rejects callbacks from an earlier lifetime even after returning to the same chat', async () => {
    let reject!: (error: Error) => void;
    set.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }));
    await show('chat-a');
    await act(async () => latest.onChange(true));
    get.mockResolvedValue({ enabled: true });
    await show('chat-b'); await show('chat-a');
    await act(async () => reject(new Error('Old lifetime')));
    expect(latest.enabled).toBe(true);
    expect(latest.error).toBeNull();
  });

  it('does not turn an unknown saved switch into an authoritative OFF after a read failure', async () => {
    get.mockRejectedValue(new Error('Read unavailable'));
    await show('saved-on-chat');
    expect(latest).toHaveProperty('disabledReason', 'Swarm could not be checked. Try again.');
    await act(async () => latest.onChange(true));
    expect(set).not.toHaveBeenCalled();
  });

  it('retains the last confirmed ON value after a refresh fails, then retries the read', async () => {
    get.mockResolvedValue({ enabled: true });
    await show('chat-a');
    get.mockRejectedValueOnce(new Error('Read unavailable'));
    await act(async () => latest.refreshAvailability());
    expect(latest.enabled).toBe(true);
    expect(latest.disabledReason).toBe('Swarm could not be checked. Try again.');
    await act(async () => latest.refreshAvailability());
    expect(latest.enabled).toBe(true);
    expect(latest.disabledReason).toBeNull();
  });

  it('reconciles a failed newest flip to the native value from the preceding serialized save', async () => {
    let resolve!: (value: { enabled: boolean }) => void;
    set.mockImplementationOnce(() => new Promise(done => { resolve = done; }))
      .mockRejectedValueOnce(new Error('Latest save failed'));
    await show('chat-a');
    get.mockResolvedValue({ enabled: true });
    await act(async () => { latest.onChange(true); latest.onChange(false); });
    expect(set).toHaveBeenCalledOnce();
    await act(async () => resolve({ enabled: true }));
    expect(set.mock.calls).toEqual([['chat-a', true], ['chat-a', false]]);
    expect(latest.enabled).toBe(true);
    expect(latest.error).toBe('Your choice was not saved. Try again.');
  });

  it('cancels an unsent old-lifetime flip and serializes the next chat behind the in-flight call', async () => {
    let reject!: (error: Error) => void;
    set.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }));
    await show('chat-a');
    await act(async () => { latest.onChange(true); latest.onChange(false); });
    get.mockResolvedValue({ enabled: true });
    await show('chat-b');
    await act(async () => latest.onChange(false));
    expect(set).toHaveBeenCalledOnce();
    await act(async () => reject(new Error('Old A failure')));
    expect(set.mock.calls).toEqual([['chat-a', true], ['chat-b', false]]);
    expect(latest.enabled).toBe(false);
    expect(latest.error).toBeNull();
  });

  it('treats applyToSession captured on a bound chat as a no-op when Send to New chat opens a new session', async () => {
    await show('chat-existing');
    const applyCapturedOnBoundChat = latest.applyToSession;
    await show('chat-created');
    await act(async () => { await expect(applyCapturedOnBoundChat('chat-created')).resolves.toBeUndefined(); });
    expect(set).not.toHaveBeenCalled();
  });
});
