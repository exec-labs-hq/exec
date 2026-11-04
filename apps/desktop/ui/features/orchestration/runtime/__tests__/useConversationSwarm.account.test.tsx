import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useConversationSwarm } from '../useConversationSwarm.js';

const get = vi.fn();
const set = vi.fn();
vi.mock('../../api/swarm.js', () => ({
  orchestrationGetSwarm: (id: string) => get(id),
  orchestrationSetSwarm: (id: string, enabled: boolean) => set(id, enabled),
}));

let root: Root;
let latest: ReturnType<typeof useConversationSwarm>;
function Probe({ id, account }: { id: string | null; account: string }): null {
  latest = useConversationSwarm(id, account);
  return null;
}
const show = async (id: string | null, account: string) => {
  await act(async () => root.render(<Probe id={id} account={account} />));
};
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
};

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.createElement('div'));
  get.mockReset().mockResolvedValue({ enabled: false });
  set.mockReset().mockImplementation(async (_id: string, enabled: boolean) => ({ enabled }));
});
afterEach(async () => { await act(async () => root.unmount()); });

describe('useConversationSwarm account fence', () => {
  it('resets an ON Home draft when the account changes while the chat stays null', async () => {
    await show(null, 'a');
    await act(async () => latest.onChange(true));
    expect(latest.enabled).toBe(true);
    await show(null, 'b');
    expect(latest.enabled).toBe(false);
  });

  it('rejects captured apply and accept callbacks from the previous account', async () => {
    await show(null, 'a');
    await act(async () => latest.onChange(true));
    const staleApply = latest.applyToSession;
    const staleAccept = latest.onSessionAccepted;
    await show(null, 'b');
    await act(async () => latest.onChange(true));
    await act(async () => { await expect(staleApply('chat-x')).rejects.toThrow(); });
    expect(set).not.toHaveBeenCalled();
    await act(async () => staleAccept('chat-x'));
    expect(latest.enabled).toBe(true);
  });

  it('does not let an applied A draft be accepted by B with the same chat id', async () => {
    await show(null, 'a');
    await act(async () => latest.onChange(true));
    await act(async () => latest.applyToSession('chat-x'));
    const staleAccept = latest.onSessionAccepted;
    await show(null, 'b');
    await act(async () => latest.onChange(true));
    await act(async () => staleAccept('chat-x'));
    expect(latest.enabled).toBe(true);
    await act(async () => { await latest.applyToSession('chat-y'); });
    expect(set).toHaveBeenLastCalledWith('chat-y', true);
  });

  it('ignores a deferred old write for the same chat id after the account changes', async () => {
    const write = deferred<{ enabled: boolean }>();
    set.mockImplementationOnce(() => write.promise);
    await show('chat-1', 'a');
    await act(async () => latest.onChange(true));
    await show('chat-1', 'b');
    await act(async () => write.resolve({ enabled: true }));
    expect(latest.enabled).toBe(false);
    expect(latest.error).toBeNull();
  });

  it('ignores a deferred old read after the account changes', async () => {
    const read = deferred<{ enabled: boolean }>();
    get.mockImplementationOnce(() => read.promise);
    await show('chat-1', 'a');
    await show('chat-1', 'b');
    await act(async () => read.resolve({ enabled: true }));
    expect(latest.enabled).toBe(false);
  });

  it('cancels a queued old-account write', async () => {
    const write = deferred<{ enabled: boolean }>();
    set.mockImplementationOnce(() => write.promise);
    await show('chat-1', 'a');
    await act(async () => { latest.onChange(true); latest.onChange(false); });
    await show('chat-1', 'b');
    await act(async () => write.resolve({ enabled: true }));
    expect(set.mock.calls).toEqual([['chat-1', true]]);
    expect(latest.enabled).toBe(false);
  });

  it('does not revive account A drafts or callbacks after A to B to A', async () => {
    await show(null, 'a');
    await act(async () => latest.onChange(true));
    await act(async () => latest.applyToSession('chat-x'));
    const staleApply = latest.applyToSession;
    const staleAccept = latest.onSessionAccepted;
    await show(null, 'b');
    await show(null, 'a');
    expect(latest.enabled).toBe(false);
    await act(async () => { await expect(staleApply('chat-x')).rejects.toThrow(); });
    await act(async () => latest.onChange(true));
    await act(async () => staleAccept('chat-x'));
    expect(latest.enabled).toBe(true);
  });
});
