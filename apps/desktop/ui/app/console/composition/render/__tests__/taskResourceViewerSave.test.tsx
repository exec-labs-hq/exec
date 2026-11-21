import { isValidElement } from 'react';
import { expect, test, vi } from 'vitest';
import type { EditWorkspaceTab } from '../../../../../entities/workspace-tab/model/types.js';
import type { PanelEntry, TaskViewerContext } from '../../../../../features/tasks/public.js';
import type { WorkspaceResourceContentAdapterProps } from '../../../../../features/workspace/components/WorkspaceResourceContentAdapter.js';
import { mapOpenedResource } from '../../../../../features/tasks/model/personal-open-map.js';
import { renderTaskResourceViewer } from '../taskResourceViewer.js';

test('Save sends the admitted digest, advances its proof, and preserves edits typed while saving', async () => {
  const mapped = mapOpenedResource({ resourceId: 'f', kind: 'file', title: 'notes.txt', version: 'v', state: 'saved', claim: null, threadId: 't', access: 'edit',
    admission: { type: 'file', name: 'notes.txt', relativePath: 'notes.txt', size: 3, modifiedAt: 1, language: 'plaintext', contentKind: 'text', mode: 'editable', content: 'old', sha256: 'old-sha', readOnly: false } });
  if (mapped.status !== 'ready' || mapped.tab.kind !== 'edit') throw new Error('Expected editor.');
  let current: EditWorkspaceTab = { ...mapped.tab, content: 'first', dirty: true };
  let finish!: (v: { resourceId: string; version: string; modifiedAt: number; size: number; sha256: string }) => void;
  const save = vi.fn(() => new Promise<Parameters<typeof finish>[0]>((resolve) => { finish = resolve; }));
  const context: TaskViewerContext = {
    visible: true, closeResource: () => undefined, openLinked: () => undefined,
    patchTab: (_key, apply) => { const next = apply(current); if (next.kind !== 'edit') throw new Error('Wrong kind.'); current = next; },
    lifecycle: {
      detach: { start: () => undefined, returnTab: () => undefined },
      artifact: { rename: async () => undefined, saveDraft: async () => 'saved', duplicate: async () => undefined, selectVersion: () => undefined, restoreVersion: async () => undefined },
      canvas: { activate: () => undefined, close: () => undefined, isFocused: () => true, popOut: () => undefined, returnHere: () => undefined },
    },
  };
  const entry: PanelEntry = { key: 'f', resourceId: 'f', kind: 'file', workerId: null, title: 'notes.txt', claim: null, status: 'ready', tab: current };
  const render = () => renderTaskResourceViewer({ worktreePath: null, navigate: () => undefined, openBrowserUrl: () => undefined, onCompose: () => undefined, save })({ ...entry, tab: current }, context);
  const element = render();
  if (!isValidElement<WorkspaceResourceContentAdapterProps>(element)) throw new Error('Expected viewer.');
  const pending = element.props.onEditSave(current);
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ expectedModifiedAt: 1, expectedSha256: 'old-sha', content: 'first' }));
  current = { ...current, content: 'second', dirty: true };
  finish({ resourceId: 'f', version: 'v2', modifiedAt: 2, size: 5, sha256: 'first-sha' });
  await pending;
  expect(current).toMatchObject({ content: 'second', savedContent: 'first', dirty: true });
  const next = render();
  if (!isValidElement<WorkspaceResourceContentAdapterProps>(next)) throw new Error('Expected viewer.');
  const again = next.props.onEditSave(current);
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ expectedModifiedAt: 2, expectedSha256: 'first-sha', content: 'second' }));
  finish({ resourceId: 'f', version: 'v3', modifiedAt: 3, size: 6, sha256: 'second-sha' });
  await again;
  expect(current.dirty).toBe(false);
});
