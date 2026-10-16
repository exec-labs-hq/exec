import { StrictMode, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { HarnessComposerProps } from '../../model/contracts.js';
import type { ComposerDraftRequest } from '../../model/draft-request.js';
import { useHarnessComposerController } from '../useHarnessComposerController.js';

const inventory = [{
  harnessId: 'codex', displayName: 'Codex', readiness: 'ready', enabled: true,
  capabilities: { modelSelection: 'native_default_only', commandDiscovery: 'none' },
  models: [{ id: 'm', displayName: 'M', isDefault: true }],
}];
vi.mock('../../../../agents/public.js', () => ({
  readLastChatAgent: () => null, rememberLastChatAgent: vi.fn(),
  useReadyHarnesses: () => ({ status: 'ready', items: inventory }),
  HarnessIcon: () => null,
}));

const handled = vi.fn();
const onSubmitText = vi.fn();
let root: Root; let host: HTMLDivElement;
let seen: ReturnType<typeof useHarnessComposerController>;
function Probe({ request, draftContextId }: { request: ComposerDraftRequest | null; draftContextId: string }) {
  seen = useHarnessComposerController({
    activeHarnessId: 'codex', activeModelId: 'm', activeConversationId: 'chat', isWorking: false, isUnavailable: false,
    onLoadModels: async () => [], onEnsureSession: vi.fn(), onSubmitText, onInvokeCommand: vi.fn(),
    onInterrupt: async () => undefined, onOpenAgentSettings: vi.fn(),
    draftContextId, draftRequest: request, onDraftRequestHandled: handled,
  } satisfies HarnessComposerProps);
  return null;
}
const offer = (request: ComposerDraftRequest | null, draftContextId: string) =>
  act(async () => root.render(<StrictMode><Probe request={request} draftContextId={draftContextId} /></StrictMode>));
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div'); document.body.append(host); root = createRoot(host); vi.clearAllMocks();
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

test.each(['managed-chat', 'task-chat', 'workspace'])('a prefill for %s preserves subsequent edits by default', async (targetTabId) => {
  await offer(null, targetTabId);
  await offer({ id: 1, targetTabId, text: 'Explore this project' }, targetTabId);
  expect(seen.input.text).toBe('Explore this project');
  expect(handled).toHaveBeenCalledExactlyOnceWith({ id: 1, status: 'applied' });
  expect(onSubmitText).not.toHaveBeenCalled();
  await act(async () => seen.input.onTextChange('My own draft'));
  await offer({ id: 2, targetTabId, text: 'Another suggestion' }, targetTabId);
  expect(seen.input.text).toBe('My own draft');
  expect(handled).toHaveBeenLastCalledWith({ id: 2, status: 'kept' });
  expect(onSubmitText).not.toHaveBeenCalled();
});

test('a suggestion addressed to another managed chat cannot fill the active draft', async () => {
  await offer({ id: 1, targetTabId: 'other-chat', text: 'Wrong destination', replace: true }, 'active-chat');
  expect(seen.input.text).toBe('');
  expect(handled).toHaveBeenCalledExactlyOnceWith({ id: 1, status: 'stale' });
  expect(onSubmitText).not.toHaveBeenCalled();
});

test.each(['managed-chat', 'task-chat', 'workspace'])('welcome suggestions replace the %s draft without submitting', async (targetTabId) => {
  await offer(null, targetTabId);
  await act(async () => seen.input.onTextChange('My own draft'));
  await offer({ id: 1, targetTabId, text: 'Plan a project', replace: true }, targetTabId);
  expect(seen.input.text).toBe('Plan a project');
  await offer({ id: 2, targetTabId, text: 'Design in Canvas', replace: true }, targetTabId);
  expect(seen.input.text).toBe('Design in Canvas');
  expect(handled.mock.calls.map(([ack]) => ack)).toEqual([
    { id: 1, status: 'applied' }, { id: 2, status: 'applied' },
  ]);
  expect(onSubmitText).not.toHaveBeenCalled();
});
