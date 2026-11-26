import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import {
  WorkspaceComposerDock,
  type WorkspaceComposerDockProps,
} from '../WorkspaceComposerDock.js';

let host: HTMLDivElement;
let root: Root;

function props(overrides: Partial<WorkspaceComposerDockProps> = {}): WorkspaceComposerDockProps {
  return {
    active: true,
    dockRef: { current: null },
    dockInsets: { left: 120, right: 240 },
    taskOrNoThread: false,
    hasDocument: false,
    renderTaskSurface: vi.fn(() => <span>Task</span>),
    renderDocumentSurface: vi.fn(() => <span>Document</span>),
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
  expect(positionedDock.firstElementChild?.className).toContain('max-w-[760px]');

  await render({ dockInsets: null });
  const dock = host.firstElementChild as HTMLDivElement;
  expect(dock.hidden).toBe(true);
  expect(dock.style.left).toBe('');
  expect(dock.className).toContain('px-4 sm:px-6');
  expect(dock.firstElementChild?.className).toContain('max-w-[760px]');
});

test('chooses exactly one surface in task, document, conversation order', async () => {
  const task = await render({ taskOrNoThread: true, hasDocument: true });
  expect(task.renderTaskSurface).toHaveBeenCalledOnce();
  expect(task.renderDocumentSurface).not.toHaveBeenCalled();
  expect(task.renderConversationSurface).not.toHaveBeenCalled();
  expect(host.textContent).toBe('Task');

  const document = await render({ hasDocument: true });
  expect(document.renderDocumentSurface).toHaveBeenCalledOnce();
  expect(host.textContent).toBe('Document');

  const conversation = await render();
  expect(conversation.renderConversationSurface).toHaveBeenCalledOnce();
  expect(host.textContent).toBe('Conversation');
});

test('opens the editor chat on entry without taking focus and preserves the composer on dismissal', async () => {
  const synchronize = vi.fn();
  const overrides = {
    editorChat: {
      projectId: 'video-1', title: 'Cloud Study', synced: true, synchronize,
      renderTranscript: () => <span>Chat transcript</span>,
    },
    renderConversationSurface: () => <textarea aria-label="Message" />,
  };
  const play = document.createElement('button');
  const onPlay = vi.fn();
  play.addEventListener('click', onPlay);
  // Timeline controls can stop pointerdown propagation to avoid starting a drag.
  play.addEventListener('pointerdown', event => event.stopPropagation());
  document.body.append(play);
  try {
    play.focus();
    const current = await render(overrides);
    const launcher = host.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!;
    const composer = host.querySelector('textarea')!;
    expect(launcher.getAttribute('aria-expanded')).toBe('true');
    expect(host.querySelector('[role="dialog"]')?.textContent).toContain('Synced to Cloud Study');
    expect(host.querySelector('[role="dialog"]')?.textContent).toContain('Chat transcript');
    expect(document.activeElement).toBe(play);

    await act(async () => composer.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })));
    expect(launcher.getAttribute('aria-expanded')).toBe('true');

    await act(async () => {
      play.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      play.focus();
      play.click();
    });
    expect(onPlay).toHaveBeenCalledOnce();
    expect(launcher.getAttribute('aria-expanded')).toBe('false');
    expect(launcher.querySelector('img')?.getAttribute('src')).toContain('brand-tile/128x128.png');
    expect(launcher.querySelector('img')?.width).toBe(34);
    expect(host.querySelector('textarea')).toBe(composer);
    expect(document.activeElement).toBe(play);

    await render({ ...overrides, dockRef: current.dockRef, editorChat: { ...overrides.editorChat, title: 'Updated title' } });
    expect(launcher.getAttribute('aria-expanded')).toBe('false');
    await act(async () => launcher.click());
    expect(synchronize).toHaveBeenCalledOnce();
    expect(launcher.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(composer);

    await act(async () => composer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(launcher.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(launcher);

    await render({ ...overrides, editorChat: { ...overrides.editorChat, projectId: 'video-2' } });
    expect(launcher.getAttribute('aria-expanded')).toBe('true');
    await act(async () => launcher.click());
    await render({ ...overrides, active: false });
    await render({ ...overrides, editorChat: { ...overrides.editorChat, projectId: 'video-2' } });
    expect(host.querySelector('[aria-expanded="true"]')).not.toBeNull();
  } finally {
    play.remove();
  }
});

test('an editor compose request reopens the dismissed panel and focuses the existing composer', async () => {
  const synchronize = vi.fn();
  const editorChat = {
    projectId: 'video-1', title: 'Cloud Study', synced: true, synchronize,
    renderTranscript: () => null,
  };
  const dockRef = { current: null };
  const renderConversationSurface = () => <textarea aria-label="Message" />;
  await render({ dockRef, editorChat, editorChatFocusRequest: 4, renderConversationSurface });
  const composer = host.querySelector('textarea')!;
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Dismiss editor chat"]')!.click());
  expect(host.querySelector('[role="dialog"]')?.hasAttribute('hidden')).toBe(true);
  await render({ dockRef, editorChat, editorChatFocusRequest: 5, renderConversationSurface });
  expect(host.querySelector('[role="dialog"]')?.hasAttribute('hidden')).toBe(false);
  expect(document.activeElement).toBe(composer);
  expect(synchronize).toHaveBeenCalledOnce();
});


test('synchronizes a standalone editor on entry without repeatedly overriding chat context', async () => {
  const synchronize = vi.fn();
  const editorChat = {
    projectId: 'video-1', title: 'Cloud Study', synced: false, synchronize,
    renderTranscript: () => null,
  };
  await render({ editorChat });
  expect(synchronize).toHaveBeenCalledOnce();
  await render({ editorChat: { ...editorChat, synced: true } });
  await render({ editorChat });
  expect(synchronize).toHaveBeenCalledOnce();
});

test('Escape closes an open Agent/Model listbox or popover without closing the Editor Chat popup', async () => {
  let pickerOpen = true;
  let popoverOpen = false;
  let preventDefaultEscape = false;
  const onDocumentEscape = vi.fn((event: KeyboardEvent) => {
    if (event.key === 'Escape') { pickerOpen = false; popoverOpen = false; }
  });
  document.addEventListener('keydown', onDocumentEscape);
  const dock = () => ({
    editorChat: { projectId: 'video-1', title: 'Cloud Study', synced: true, renderTranscript: () => null },
    renderConversationSurface: () => (
      <div>
        <button
          type="button"
          aria-label="Choose coding agent"
          aria-haspopup="listbox"
          aria-expanded={pickerOpen}
          onKeyDown={(e) => { if (preventDefaultEscape && e.key === 'Escape') e.preventDefault(); }}
        />
        {pickerOpen && <div role="listbox" aria-label="Coding agents"><button type="button">Codex</button></div>}
        {popoverOpen && <div data-state="open"><button type="button" aria-label="Popover item">Model</button></div>}
      </div>
    ),
  });
  try {
    await render(dock());
    const launcher = host.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!;
    const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="Choose coding agent"]')!;
    trigger.focus();

    await act(async () => { trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
    expect(onDocumentEscape).toHaveBeenCalledTimes(1);
    expect(launcher.getAttribute('aria-expanded')).toBe('true');

    popoverOpen = true;
    await render(dock());
    const popButton = host.querySelector<HTMLButtonElement>('button[aria-label="Popover item"]')!;
    await act(async () => { popButton.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
    expect(launcher.getAttribute('aria-expanded')).toBe('true');

    preventDefaultEscape = true;
    await render(dock());
    await act(async () => { trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
    expect(launcher.getAttribute('aria-expanded')).toBe('true');

    preventDefaultEscape = false;
    await render(dock());
    await act(async () => { trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
    expect(launcher.getAttribute('aria-expanded')).toBe('false');
  } finally {
    document.removeEventListener('keydown', onDocumentEscape);
  }
});

test('clicking Dismiss or Try again inside a floating Toast keeps Editor Chat open', async () => {
  const toastRegion = document.createElement('div');
  toastRegion.setAttribute('role', 'region');
  toastRegion.setAttribute('aria-label', 'Notifications');
  const dismissBtn = document.createElement('button');
  dismissBtn.setAttribute('data-exec-toast', 'error');
  toastRegion.append(dismissBtn);
  document.body.append(toastRegion);
  try {
    await render({
      editorChat: { projectId: 'video-1', title: 'Cloud Study', synced: true, renderTranscript: () => null },
    });
    const launcher = host.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!;
    expect(launcher.getAttribute('aria-expanded')).toBe('true');
    await act(async () => {
      dismissBtn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true }));
      dismissBtn.click();
    });
    expect(launcher.getAttribute('aria-expanded')).toBe('true');
  } finally {
    toastRegion.remove();
  }
});
