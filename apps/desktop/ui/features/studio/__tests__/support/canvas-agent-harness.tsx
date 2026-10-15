import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, vi } from 'vitest';
import type { CanvasWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';
import type { CanvasAgent, CanvasAgentStart } from '../../agent/model/contracts.js';
import { useCanvasAgent } from '../../agent/runtime/useCanvasAgent.js';
import { arm } from './canvas-agent-native-mocks.js';

export const tab: CanvasWorkspaceTab = {
  id: 'tab-1', kind: 'canvas', title: 'Onboarding', projectId: 'cp_1', slug: 'onboarding',
  threadId: 'thread-1', pageId: null,
};

/** Live view of the mounted hook; read it after `await mount()`. */
export const live = {
  agent: undefined as unknown as CanvasAgent,
  tabs: [tab] as CanvasWorkspaceTab[],
  account: 'user-1',
  settle: vi.fn(),
  bump: () => undefined as void,
  unmount: async (): Promise<void> => undefined,
};

const roots: Array<ReturnType<typeof createRoot>> = [];
afterEach(async () => { await live.unmount(); roots.length = 0; });

export async function mount(): Promise<void> {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  arm();
  live.tabs = [tab];
  live.account = 'user-1';
  live.settle = vi.fn().mockResolvedValue(undefined);
  function Harness(): null {
    const [, setVersion] = useState(0);
    live.bump = () => setVersion((value) => value + 1);
    live.agent = useCanvasAgent({
      readTab: (id) => live.tabs.find((item) => item.id === id) ?? null,
      accountKey: () => live.account,
      settleTab: (id) => live.settle(id) as Promise<void>,
    });
    return null;
  }
  const root = createRoot(document.createElement('div'));
  roots.push(root);
  let mounted = true;
  live.unmount = async () => { if (!mounted) return; mounted = false; await act(async () => root.unmount()); };
  await act(async () => root.render(<Harness />));
}

export const request = (patch: Partial<CanvasAgentStart> = {}): CanvasAgentStart => ({
  projectId: 'cp_1', tabId: 'tab-1', threadId: 'thread-1', instruction: 'Design a hero',
  harnessId: 'codex', modelId: 'selected-model', agentLabel: 'Codex',
  imageModel: 'openrouter:google/gemini-3-pro-image', selection: [], ...patch,
});

/** Let every already-resolved mock promise run to completion. */
export const drain = (): Promise<void> => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

export async function start(patch: Partial<CanvasAgentStart> = {}): Promise<boolean> {
  let admitted = false;
  await act(async () => { admitted = live.agent.start(request(patch)); });
  await drain();
  return admitted;
}
export const inAct = (work: () => void | Promise<void>): Promise<void> => act(async () => { await work(); });
