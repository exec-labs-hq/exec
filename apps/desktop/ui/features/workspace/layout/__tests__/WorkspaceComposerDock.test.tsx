import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import {
  WorkspaceComposerDock,
  type WorkspaceComposerDockProps,
} from '../WorkspaceComposerDock.js';

let host: HTMLDivElement;
let root: Root;
const here = dirname(fileURLToPath(import.meta.url));
const read = (path: string): string => readFileSync(resolve(here, path), 'utf8');

function props(overrides: Partial<WorkspaceComposerDockProps> = {}): WorkspaceComposerDockProps {
  return {
    active: true,
    dockRef: { current: null },
    dockInsets: { left: 120, right: 240 },
    sidebarOpen: false,
    showRight: false,
    voiceMode: false,
    taskOrNoThread: false,
    hasDocument: false,
    suppressConversation: false,
    renderTaskSurface: vi.fn(() => <span>Task</span>),
    renderDocumentSurface: vi.fn(() => <span>Document</span>),
    renderVoiceSurface: vi.fn(() => <span>Voice</span>),
    renderConversationSurface: vi.fn(() => <span>Conversation</span>),
    ...overrides,
  };
}

async function render(overrides: Partial<WorkspaceComposerDockProps> = {}): Promise<WorkspaceComposerDockProps> {
  const next = props(overrides);
  await act(async () => root.render(<WorkspaceComposerDock {...next} />));
  return next;
}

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

test('mounts only while live and preserves the dock geometry', async () => {
  const inactive = await render({ active: false });
  expect(host.firstElementChild).toBeNull();
  expect(inactive.renderConversationSurface).not.toHaveBeenCalled();

  await render();
  const positionedDock = host.firstElementChild as HTMLDivElement;
  expect(positionedDock.hidden).toBe(false);
  expect(positionedDock.style.left).toBe('120px');
  expect(positionedDock.style.right).toBe('240px');
  expect(positionedDock.firstElementChild?.className).toContain('max-w-[820px]');

  await render({ dockInsets: null, sidebarOpen: true, showRight: true });
  const dock = host.firstElementChild as HTMLDivElement;
  expect(dock.hidden).toBe(true);
  expect(dock.style.left).toBe('');
  expect(dock.className).toContain('px-4 sm:px-6');
  expect(dock.firstElementChild?.className).toContain('max-w-[860px]');
});

test('chooses exactly one surface in task, document, voice, plan, conversation order', async () => {
  const task = await render({ taskOrNoThread: true, hasDocument: true, voiceMode: true });
  expect(task.renderTaskSurface).toHaveBeenCalledOnce();
  expect(task.renderDocumentSurface).not.toHaveBeenCalled();
  expect(task.renderVoiceSurface).not.toHaveBeenCalled();
  expect(task.renderConversationSurface).not.toHaveBeenCalled();
  expect(host.textContent).toBe('Task');

  const document = await render({ hasDocument: true, voiceMode: true });
  expect(document.renderDocumentSurface).toHaveBeenCalledOnce();
  expect(document.renderVoiceSurface).not.toHaveBeenCalled();
  expect(host.textContent).toBe('Document');

  const voice = await render({ voiceMode: true, suppressConversation: true });
  expect(voice.renderVoiceSurface).toHaveBeenCalledOnce();
  expect(host.textContent).toBe('Voice');
  expect(host.firstElementChild?.className).toContain('pb-5');

  const plan = await render({ suppressConversation: true });
  expect(plan.renderConversationSurface).not.toHaveBeenCalled();
  expect(host.textContent).toBe('');

  const conversation = await render();
  expect(conversation.renderConversationSurface).toHaveBeenCalledOnce();
  expect(host.textContent).toBe('Conversation');
});

test('the console composition adapter consumes the dock through the Workspace public port', () => {
  const publicPort = read('../../public.ts');
  const consoleSurface = read('../../../../app/console/composition/ConsoleComposerSurface.tsx');
  expect(publicPort).toContain("export { WorkspaceComposerDock } from './layout/WorkspaceComposerDock.js';");
  expect(consoleSurface).toContain("from '../../../features/workspace/public.js'");
  expect(consoleSurface).toContain('<WorkspaceComposerDock');
  expect(consoleSurface).toContain('renderTaskSurface=');
  expect(consoleSurface).toContain('renderDocumentSurface=');
  expect(consoleSurface).toContain('renderVoiceSurface=');
  expect(consoleSurface).toContain('renderConversationSurface=');
});
