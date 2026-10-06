import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { ChatWorkspaceTab } from '../../../../../entities/workspace-tab/model/types.js';
import { WorkspaceTabContextMenu } from '../WorkspaceTabContextMenu.js';

let host: HTMLDivElement;
let root: Root;

const chatTab: ChatWorkspaceTab = {
  id: 'tab_1',
  kind: 'chat',
  title: 'Auth refactor',
  sessionId: 'conversation_1',
  threadId: 'thread_1',
  harnessId: 'codex',
  selectedModelId: null,
};

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test('keeps tab actions without offering conversation tracking', async () => {
  const onRequestRename = vi.fn();
  const onDismiss = vi.fn();
  await act(async () => {
    root.render(
      <WorkspaceTabContextMenu
        target={{ id: chatTab.id, x: 20, y: 20 }}
        tab={chatTab}
        trigger={() => host}
        onClose={vi.fn()}
        onRequestRename={onRequestRename}
        onTogglePin={vi.fn()}
        onSplit={vi.fn()}
        onDismiss={onDismiss}
      />,
    );
  });

  const buttons = [...document.body.querySelectorAll<HTMLButtonElement>('button')];
  expect(buttons.some((button) => button.textContent === 'Track this')).toBe(false);
  expect(buttons.map((button) => button.textContent)).toContain('Move Tab to Split Right');
  await act(async () => buttons.find((button) => button.textContent === 'Change Title')?.click());
  expect(onRequestRename).toHaveBeenCalledWith(chatTab.id);
  expect(onDismiss).toHaveBeenCalledOnce();
});
