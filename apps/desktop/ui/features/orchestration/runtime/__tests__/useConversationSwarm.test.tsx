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
    latest = useConversationSwarm(conversationId);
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
});
