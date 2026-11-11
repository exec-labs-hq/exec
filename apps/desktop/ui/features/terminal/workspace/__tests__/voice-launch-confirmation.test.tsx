import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { useTerminalPromptDelivery } from '../useTerminalPromptDelivery.js';

const native = vi.hoisted(() => ({ confirm: vi.fn() }));
vi.mock('../../runtime/terminalPromptDelivery.js', () => ({ confirmTerminalLaunch: native.confirm }));

test('voice launch handoff stays pending until native terminal launch is confirmed', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(document.createElement('div'));
  let delivery!: ReturnType<typeof useTerminalPromptDelivery>;
  let confirm!: () => void;
  native.confirm.mockImplementation(() => new Promise<void>(resolve => { confirm = resolve; }));
  const open = vi.fn(() => ({ threadId: 't', slotId: 'slot' }));
  function Probe() {
    delivery = useTerminalPromptDelivery({
      activeThread: { id: 't', repositoryId: 'r', worktreePath: '/worktree', title: 'Main', branch: 'main', state: 'active', lastActive: 0, pinned: false, createdAt: 0, updatedAt: 0 },
      navigate: vi.fn(), openTerminalAgentTab: open, openFreshTerminalAgentTab: open,
      sendTerminalPrompt: vi.fn(), workspaceTabs: { tabs: [], activeId: '' },
    });
    return null;
  }
  try {
    await act(async () => root.render(<Probe />));
    let sent = false;
    const request = delivery.prefillTerminalAgentPrompt(
      { id: 'terminal:curated:antigravity', name: 'AGY', icon: 'antigravity', acceptsLaunchPrompt: true },
      'Read the README', 't', true, { confirmLaunch: true },
    ).then(() => { sent = true; });
    await Promise.resolve(); await Promise.resolve();
    expect(sent).toBe(false);
    expect(native.confirm).toHaveBeenCalledWith('t', 'slot', 'AGY');
    confirm(); await request;
    expect(sent).toBe(true);
  } finally {
    await act(async () => root.unmount());
  }
});
