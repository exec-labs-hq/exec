import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { AssistantMessageFooter } from '../AssistantMessageFooter.js';

const mocks = vi.hoisted(() => ({
  writeText: vi.fn().mockResolvedValue(undefined),
  onForkToManaged: vi.fn(),
  onForkToTerminal: vi.fn(),
  chatAgents: [
    { harnessId: 'claude_code', displayName: 'Claude Code', models: [] },
    { harnessId: 'codex', displayName: 'Codex', models: [] },
  ],
  terminalAgents: [
    { id: 'claude', displayName: 'Claude', icon: 'claude', acceptsLaunchPrompt: true },
    { id: 'codex', displayName: 'Codex', icon: 'codex', acceptsLaunchPrompt: false },
  ],
}));

vi.mock('../../../../agents/public.js', () => ({
  HarnessIcon: ({ harnessId }: { harnessId: string }) => <span data-testid={`icon-${harnessId}`} />,
  useReadyHarnesses: () => ({ items: mocks.chatAgents, status: 'ready' }),
}));

vi.mock('../../../../terminal/public.js', () => ({
  useTerminalAgentCatalog: () => ({ items: mocks.terminalAgents, status: 'ready' }),
  launchableTerminalAgents: (items: unknown[]) => items,
}));

let host: HTMLDivElement;
let root: Root;
let originalClipboard: PropertyDescriptor | undefined;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);

  originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: mocks.writeText },
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
  else Reflect.deleteProperty(navigator, 'clipboard');
  vi.clearAllMocks();
});

test('renders duration and timestamp formatting cleanly', async () => {
  const createdAt = 1727780000;
  await act(async () => {
    root.render(
      <AssistantMessageFooter
        content="Here is the assistant response."
        createdAt={createdAt}
        durationSeconds={36}
        onForkToManaged={mocks.onForkToManaged}
        onForkToTerminal={mocks.onForkToTerminal}
      />,
    );
  });

  const timing = host.querySelector('.type-micro');
  expect(timing?.textContent).toContain('36s');
});

test('clicking copy button copies message text to clipboard', async () => {
  await act(async () => {
    root.render(
      <AssistantMessageFooter
        content="Copyable assistant message."
        createdAt={Math.floor(Date.now() / 1000)}
        durationSeconds={12}
        onForkToManaged={mocks.onForkToManaged}
        onForkToTerminal={mocks.onForkToTerminal}
      />,
    );
  });

  const copyButton = host.querySelector('button[aria-label="Copy message"]') as HTMLButtonElement;
  expect(copyButton).toBeTruthy();

  await act(async () => {
    copyButton.click();
  });

  expect(mocks.writeText).toHaveBeenCalledWith('Copyable assistant message.');
  expect(copyButton.getAttribute('aria-label')).toBe('Copied');
});

test('clicking continue button toggles agent selector and emits callbacks', async () => {
  await act(async () => {
    root.render(
      <AssistantMessageFooter
        content="Assistant message content."
        createdAt={Math.floor(Date.now() / 1000)}
        durationSeconds={45}
        onForkToManaged={mocks.onForkToManaged}
        onForkToTerminal={mocks.onForkToTerminal}
      />,
    );
  });

  const continueButton = host.querySelector('button[aria-label="Continue with agent"]') as HTMLButtonElement;
  expect(continueButton).toBeTruthy();
  expect(continueButton.getAttribute('aria-expanded')).toBe('false');

  await act(async () => {
    continueButton.click();
  });

  expect(continueButton.getAttribute('aria-expanded')).toBe('true');
  const menu = document.querySelector('[role="menu"][aria-label="Continue with agent"]');
  expect(menu).toBeTruthy();

  const claudeRow = Array.from(document.querySelectorAll('[role="menuitem"]')).find((el) =>
    el.textContent?.includes('Claude Code'),
  ) as HTMLButtonElement;
  expect(claudeRow).toBeTruthy();

  await act(async () => {
    claudeRow.click();
  });

  expect(mocks.onForkToManaged).toHaveBeenCalledWith('claude_code', 'Claude Code');
});

test('keyboard ArrowDown on continue button opens the menu', async () => {
  await act(async () => {
    root.render(
      <AssistantMessageFooter
        content="Assistant message content."
        createdAt={Math.floor(Date.now() / 1000)}
        durationSeconds={45}
        onForkToManaged={mocks.onForkToManaged}
        onForkToTerminal={mocks.onForkToTerminal}
      />,
    );
  });

  const continueButton = host.querySelector('button[aria-label="Continue with agent"]') as HTMLButtonElement;
  await act(async () => {
    continueButton.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  });

  const menu = document.querySelector('[role="menu"][aria-label="Continue with agent"]');
  expect(menu).toBeTruthy();
});

test('selecting a terminal agent invokes onForkToTerminal callback', async () => {
  await act(async () => {
    root.render(
      <AssistantMessageFooter
        content="Assistant message content."
        createdAt={Math.floor(Date.now() / 1000)}
        durationSeconds={45}
        onForkToManaged={mocks.onForkToManaged}
        onForkToTerminal={mocks.onForkToTerminal}
      />,
    );
  });

  const continueButton = host.querySelector('button[aria-label="Continue with agent"]') as HTMLButtonElement;
  await act(async () => {
    continueButton.click();
  });

  const terminalRow = Array.from(document.querySelectorAll('[role="menuitem"]')).find((el) =>
    el.textContent?.trim() === 'Claude',
  ) as HTMLButtonElement;
  expect(terminalRow).toBeTruthy();

  await act(async () => {
    terminalRow.click();
  });

  expect(mocks.onForkToTerminal).toHaveBeenCalledWith({
    id: 'claude',
    name: 'Claude',
    icon: 'claude',
    acceptsLaunchPrompt: true,
  });
});

test('a surface with no terminal offers only managed agents, and none at all hides the button', async () => {
  await act(async () => {
    root.render(<AssistantMessageFooter content="x" createdAt={1} onForkToManaged={mocks.onForkToManaged} />);
  });
  const button = host.querySelector('button[aria-label="Continue with agent"]') as HTMLButtonElement;
  await act(async () => button.click());
  const labels = Array.from(document.querySelectorAll('[role="menu"] p')).map((el) => el.textContent);
  expect(labels).toContain('Managed agents');
  expect(labels).not.toContain('Terminal agents');
  expect(document.querySelectorAll('[role="menuitem"]')).toHaveLength(2);
  await act(async () => {
    root.render(<AssistantMessageFooter content="x" createdAt={1} />);
  });
  expect(host.querySelector('button[aria-label="Continue with agent"]')).toBeNull();
});


test('keeps a continuation menu within its parent overlay when it provides a local portal root', async () => {
  await act(async () => {
    root.render(
      <div data-local-overlay-root>
        <AssistantMessageFooter content="Assistant message" createdAt={1727780000} onForkToManaged={mocks.onForkToManaged} />
      </div>,
    );
  });
  const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="Continue with agent"]')!;
  await act(async () => trigger.click());
  const menu = host.querySelector('[data-local-overlay-root] [role="menu"]');
  expect(menu).not.toBeNull();
});
