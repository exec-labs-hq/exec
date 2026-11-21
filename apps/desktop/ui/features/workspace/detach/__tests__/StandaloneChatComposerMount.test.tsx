import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { ChatWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';

vi.mock('../../../orchestration/api/settings.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../orchestration/api/settings.js')>(),
  orchestrationGetSettings: vi.fn(async () => ({ delegationEnabled: false })),
}));
vi.mock('../../../agents/public.js', () => ({
  readLastChatAgent: () => null, rememberLastChatAgent: vi.fn(), HarnessIcon: () => null,
  useReadyHarnesses: () => ({ status: 'ready', items: [{
    harnessId: 'claude', displayName: 'Claude', readiness: 'ready', enabled: true, supportsLoops: false,
    capabilities: { modelSelection: 'native_default_only', commandDiscovery: 'none' },
    models: [{ id: 'opus', displayName: 'Opus', isDefault: true }],
  }] }),
}));
vi.mock('../../../../platform/tauri/harness/sessions.js', () => ({
  interruptHarnessSession: vi.fn(), invokeHarnessCommand: vi.fn(), resumeHarnessSession: vi.fn(), sendHarnessText: vi.fn(),
}));

import { StandaloneChatComposer } from '../StandaloneChatComposer.js';

const tab = { id: 'c1', kind: 'chat', title: 'Chat', sessionId: 's1', harnessId: 'claude', selectedModelId: 'opus', threadId: 't' } as ChatWorkspaceTab & { sessionId: string };
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

test('the real prompt composer mounts in a window with none of the console around it', async () => {
  await act(async () => root.render(<StandaloneChatComposer tab={tab} working={false} setTabs={vi.fn()} onSent={vi.fn()} />));
  expect(host.querySelector('form[aria-label="Prompt composer"]')).not.toBeNull();
  expect(host.querySelector('textarea, [contenteditable="true"], [role="textbox"]')).not.toBeNull();
});
