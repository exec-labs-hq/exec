import { StrictMode, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { HarnessInventoryItem } from '../../../../../../../../packages/core/src/harness-host/protocol.js';
import type { HarnessComposerProps } from '../../model/contracts.js';
import type { ComposerDraftRequest } from '../../model/draft-request.js';
import { useHarnessComposerController } from '../useHarnessComposerController.js';

const inventory = [{
  harnessId: 'codex', displayName: 'Codex', readiness: 'ready', enabled: true,
  capabilities: { modelSelection: 'native_default_only', commandDiscovery: 'none' },
  models: [{ id: 'm', displayName: 'M', isDefault: true }],
}] as unknown as HarnessInventoryItem[];
vi.mock('../../../../agents/public.js', () => ({
  readLastChatAgent: () => null, rememberLastChatAgent: vi.fn(),
  useReadyHarnesses: () => ({ status: 'ready', items: inventory }),
  HarnessIcon: () => null,
}));

const handled = vi.fn();
const onSubmitText = vi.fn();
let root: Root; let host: HTMLDivElement;
let seen: ReturnType<typeof useHarnessComposerController>;
function Probe({ request, scoped }: { request: ComposerDraftRequest | null; scoped: string | null }) {
  seen = useHarnessComposerController({
    activeHarnessId: 'codex', activeModelId: 'm', activeConversationId: 'chat', isWorking: false, isUnavailable: false,
    onLoadModels: async () => [], onEnsureSession: vi.fn(), onSubmitText, onInvokeCommand: vi.fn(),
    onInterrupt: async () => undefined, onOpenAgentSettings: vi.fn(),
    canvasContextTabId: scoped, draftRequest: request, onDraftRequestHandled: handled,
  } satisfies HarnessComposerProps);
  return null;
}
const offer = (request: ComposerDraftRequest | null, scoped: string | null = 'canvas-a') =>
  act(async () => root.render(<StrictMode><Probe request={request} scoped={scoped} /></StrictMode>));
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div'); document.body.append(host); root = createRoot(host); vi.clearAllMocks();
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

test('an empty draft takes the text of a request for the scoped target, once, without submitting', async () => {
  await offer(null);
  const request = { id: 1, targetTabId: 'canvas-a', text: 'Generate an image here: ' };
  await offer(request);
  await offer(request);
  expect(seen.input.text).toBe('Generate an image here: ');
  expect(handled).toHaveBeenCalledExactlyOnceWith({ id: 1, status: 'applied' });
  expect(onSubmitText).not.toHaveBeenCalled();
});

test('an explicit destination handoff keeps both file and pasted-text attachments without sending', async () => {
  await offer(null);
  await act(async () => seen.input.onTextChange('Keep this question'));
  const attachments = [
    { kind: 'path' as const, id: 'file', path: '/example/notes.md', name: 'notes.md' },
    { kind: 'pasted-text' as const, id: 'paste', name: 'Pasted text.txt' as const, text: 'Private supporting details' },
  ];
  await offer({ id: 8, targetTabId: 'canvas-a', text: 'Keep this question', attachments, replace: true });
  expect(seen.input.text).toBe('Keep this question');
  expect(seen.attachments.attachments).toEqual(attachments);
  expect(onSubmitText).not.toHaveBeenCalled();
});

test('a non-empty draft is kept as it is and the request is answered kept', async () => {
  await offer(null);
  await act(async () => seen.input.onTextChange('make it warmer'));
  await offer({ id: 2, targetTabId: 'canvas-a', text: 'A new version of this: ' });
  expect(seen.input.text).toBe('make it warmer');
  expect(handled).toHaveBeenCalledExactlyOnceWith({ id: 2, status: 'kept' });
});

test.each([['another tab', 'canvas-b'], ['no scoped target', null]])('a request for a target that is not scoped (%s) is answered stale and changes nothing', async (_name, scoped) => {
  await offer(null, scoped);
  await offer({ id: 3, targetTabId: 'canvas-a', text: 'Generate an image here: ' }, scoped);
  expect(seen.input.text).toBe('');
  expect(handled).toHaveBeenCalledExactlyOnceWith({ id: 3, status: 'stale' });
});

test('a whitespace-only draft counts as empty and a later request id is answered separately', async () => {
  await offer(null);
  await act(async () => seen.input.onTextChange('   '));
  await offer({ id: 4, targetTabId: 'canvas-a', text: 'x: ' });
  expect(seen.input.text).toBe('x: ');
  await offer({ id: 5, targetTabId: 'canvas-a', text: 'y: ' });
  expect(seen.input.text).toBe('x: ');
  expect(handled.mock.calls.map(([ack]) => ack)).toEqual([{ id: 4, status: 'applied' }, { id: 5, status: 'kept' }]);
});
