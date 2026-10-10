import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { useComposerTarget } from '../useComposerTarget.js';
import type { HarnessInventoryItem } from '../../../../../../../../packages/core/src/harness-host/protocol.js';

const readyHarnesses = { status: 'ready', items: [{
  harnessId: 'codex', displayName: 'Codex', capabilities: { modelSelection: 'native_default_only' },
  models: [{ id: 'original', displayName: 'Original' }, { id: 'armed', displayName: 'Armed' }, { id: 'document', displayName: 'Document' }],
}, {
  harnessId: 'opencode', displayName: 'OpenCode', capabilities: { modelSelection: 'native_default_only' },
  models: [{ id: 'oc-default', displayName: 'OC Default', isDefault: true }],
}] as unknown as HarnessInventoryItem[] };
vi.mock('../../../../agents/public.js', () => ({
  useReadyHarnesses: () => readyHarnesses, readLastChatAgent: () => null, rememberLastChatAgent: vi.fn(),
}));

test('a document model choice preserves the armed new-chat model when returning to the same chat', async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(document.createElement('div'));
  let current!: ReturnType<typeof useComposerTarget>;
  const load = vi.fn(async () => []);
  function Harness({ documentTarget }: { documentTarget: boolean }) {
    current = useComposerTarget({
      activeConversationId: 'chat', activeHarnessId: 'codex', activeModelId: 'original', documentTarget,
      dismissPicker: vi.fn(), onClearCommands: vi.fn(), onLoadModels: load,
      releaseTerminalAgent: false, selectedRepositoryId: null, terminalAgents: [], layout: 'docked',
    });
    return null;
  }
  try {
    await act(async () => root.render(createElement(Harness, { documentTarget: false })));
    await act(async () => current.chooseModel('armed'));
    await act(async () => current.confirmSwitch(current.pendingSwitch!));
    expect(current.selectedModel).toBe('armed');
    await act(async () => root.render(createElement(Harness, { documentTarget: true })));
    await act(async () => current.chooseModel('document'));
    expect(current.selectedModel).toBe('document');
    await act(async () => root.render(createElement(Harness, { documentTarget: false })));
    expect(current.selectedModel).toBe('armed');
    expect(current.armedSwitch?.modelId).toBe('armed');
  } finally { await act(async () => root.unmount()); }
});

test('picking another agent keeps that agent\'s model instead of snapping back to the previous pick', async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(document.createElement('div'));
  let current!: ReturnType<typeof useComposerTarget>;
  function Harness() {
    current = useComposerTarget({
      activeConversationId: null, activeHarnessId: null, activeModelId: null,
      dismissPicker: vi.fn(), onClearCommands: vi.fn(), onLoadModels: async () => [],
      releaseTerminalAgent: false, selectedRepositoryId: null, terminalAgents: [], layout: 'home',
    });
    return null;
  }
  try {
    await act(async () => root.render(createElement(Harness)));
    await act(async () => current.chooseHarness('opencode'));
    expect(current.harnessId).toBe('opencode');
    expect(current.selectedModel).toBe('oc-default');
  } finally { await act(async () => root.unmount()); }
});
