import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { useComposerDraftState, useComposerWorkspaceSelector } from '../useComposerDraftState.js';
import { useComposerDraftRequest } from '../useComposerDraftRequest.js';
import type { ComposerWorkspaceSelector } from '../../model/composer-ports.js';
import type { ComposerDraftRequest } from '../../model/draft-request.js';

type WorkspaceContext = Parameters<ComposerWorkspaceSelector>[0];
const file = { kind: 'path' as const, id: 'file', path: '/example/spec.md', name: 'spec.md' };
const pasted = { kind: 'pasted-text' as const, id: 'paste', name: 'Pasted text.txt' as const, text: 'Supporting notes' };
let host: HTMLDivElement;
let root: Root;
let draft: ReturnType<typeof useComposerDraftState>;
let context: WorkspaceContext;
const handled = vi.fn();
const selector: ComposerWorkspaceSelector = next => { context = next; return null; };

function Probe({ request }: { request: ComposerDraftRequest | null }): React.ReactNode {
  draft = useComposerDraftState({ initialText: 'Initial request', initialPastedTextAttachments: [] });
  const accessory = useComposerWorkspaceSelector(selector, { text: draft.text, attachments: draft.attachments },
    { harnessId: 'codex', modelId: 'model', effort: null });
  useComposerDraftRequest({ request, onHandled: handled, scopedTabId: 'bot', text: draft.text,
    setText: draft.setText, setAttachments: draft.setAttachments });
  return accessory?.({ open: true, onOpenChange: vi.fn(), compact: false });
}
const render = (request: ComposerDraftRequest | null = null) => act(async () => root.render(<Probe request={request} />));
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }); handled.mockClear();
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

test('a previously captured destination callback reads text and attachments edited during its await', async () => {
  await render();
  const beforeLookup = context;
  await act(async () => { draft.setText('Edited while choosing'); draft.setAttachments([file, pasted]); });
  expect(beforeLookup.draft).toEqual({ text: 'Initial request', attachments: [] });
  expect(beforeLookup.getDraft()).toEqual({ text: 'Edited while choosing', attachments: [file, pasted] });
  expect(context.agent).toEqual({ harnessId: 'codex', modelId: 'model', effort: null });
});

test('the last draft remains available to an admitted navigation callback after its source unmounts', async () => {
  await render();
  const read = context.getDraft;
  await act(async () => { draft.setText('Last unsent draft'); draft.setAttachments([pasted]); });
  await act(async () => root.render(null));
  expect(read()).toEqual({ text: 'Last unsent draft', attachments: [pasted] });
});

test('a negative transfer ID is applied after a positive prefill ID in the same mounted composer', async () => {
  await render({ id: 1, targetTabId: 'bot', text: 'Earlier prefill', replace: true });
  expect(draft.text).toBe('Earlier prefill');
  await render({ id: -1, targetTabId: 'bot', text: 'Transferred request', attachments: [file, pasted], replace: true });
  expect(draft.text).toBe('Transferred request');
  expect(draft.attachments).toEqual([file, pasted]);
  expect(handled.mock.calls.map(([ack]) => ack)).toEqual([
    { id: 1, status: 'applied' }, { id: -1, status: 'applied' },
  ]);
});

test('preserveDraft merges an authoring brief idempotently while keeping existing draft text and attachments', async () => {
  await render();
  await act(async () => {
    draft.setText('Use a warm coral palette');
    draft.setAttachments([file]);
  });
  await render({ id: 10, targetTabId: 'bot', text: 'Create an editable motion graphic.\n\nCreative brief: ', preserveDraft: true });
  expect(draft.text).toBe('Create an editable motion graphic.\n\nCreative brief: Use a warm coral palette');
  expect(draft.attachments).toEqual([file]);

  // Second click is idempotent and does not duplicate the brief
  await render({ id: 11, targetTabId: 'bot', text: 'Create an editable motion graphic.\n\nCreative brief: ', preserveDraft: true });
  expect(draft.text).toBe('Create an editable motion graphic.\n\nCreative brief: Use a warm coral palette');
  expect(draft.attachments).toEqual([file]);
});
