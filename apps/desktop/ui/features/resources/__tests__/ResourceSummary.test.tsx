import { act, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

vi.mock('../../../platform/tauri/app.js', () => ({
  getProcessResources: () => Promise.resolve(null),
  keepAwakeSupported: () => Promise.resolve(false),
  setKeepAwake: () => Promise.resolve(false),
}));

import { PopoverMenu } from '../../../components/menu/PopoverMenu.js';
import { ResourceSummary } from '../components/ResourceSummary.js';

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.body.querySelectorAll('[role="menu"], [role="dialog"]').forEach((node) => node.remove());
  vi.useRealTimers();
});

const triggerButton = (scope: ParentNode = document.body) =>
  scope.querySelector<HTMLButtonElement>('[role="menuitem"][aria-label^="Agent resources"]');
const dialogPanel = () =>
  document.body.querySelector<HTMLElement>('[role="dialog"][aria-label="Agent resources"]');

test('the summary renders as a menuitem reading 0 MB before any agent process exists', async () => {
  await act(async () => root.render(<ResourceSummary />));
  expect(host.querySelector('[role="menuitem"][aria-label="Agent resources, 0 MB memory, 0 processes, 0% CPU"]')).not.toBeNull();
});

test('hover-then-click pins the breakdown open instead of closing, and a second click unpins it', async () => {
  await act(async () => root.render(<ResourceSummary />));
  const button = triggerButton(host)!;
  expect(button).not.toBeNull();

  await act(async () => { button.dispatchEvent(new PointerEvent('pointerenter', { bubbles: true })); });
  expect(dialogPanel()).not.toBeNull();

  await act(async () => { button.click(); });
  await act(async () => { button.dispatchEvent(new PointerEvent('pointerleave', { bubbles: true })); });
  await act(async () => { await vi.advanceTimersByTimeAsync(200); });
  expect(dialogPanel()).not.toBeNull();

  await act(async () => { button.click(); });
  expect(dialogPanel()).toBeNull();
});

test('pointer transit from trigger onto the breakdown panel within 80ms keeps it open', async () => {
  await act(async () => root.render(<ResourceSummary />));
  const button = triggerButton(host)!;

  await act(async () => { button.dispatchEvent(new PointerEvent('pointerenter', { bubbles: true })); });
  const panel = dialogPanel()!;
  expect(panel).not.toBeNull();

  await act(async () => { button.dispatchEvent(new PointerEvent('pointerleave', { bubbles: true })); });
  await act(async () => { await vi.advanceTimersByTimeAsync(40); });
  await act(async () => { panel.dispatchEvent(new PointerEvent('pointerenter', { bubbles: true })); });
  await act(async () => { await vi.advanceTimersByTimeAsync(200); });
  expect(dialogPanel()).not.toBeNull();

  await act(async () => { panel.dispatchEvent(new PointerEvent('pointerleave', { bubbles: true })); });
  await act(async () => { await vi.advanceTimersByTimeAsync(100); });
  expect(dialogPanel()).toBeNull();
});

test('keyboard activation opens the breakdown, Escape closes only the breakdown, and clicking inside keeps PopoverMenu open', async () => {
  function MenuWithResource(): React.JSX.Element {
    const [open, setOpen] = useState(true);
    const triggerRef = useRef<HTMLButtonElement>(null);
    const panelRef = useRef<HTMLElement | null>(null);
    return (
      <div>
        <button ref={triggerRef} type="button">Account</button>
        <PopoverMenu
          target={open ? { x: 10, y: 10 } : null}
          width={248}
          ariaLabel="Account and workspace"
          trigger={() => triggerRef.current}
          additionalSafeNodes={() => [panelRef.current]}
          onDismiss={() => setOpen(false)}
        >
          <ResourceSummary panelRef={panelRef} />
        </PopoverMenu>
      </div>
    );
  }

  await act(async () => root.render(<MenuWithResource />));
  const menu = document.body.querySelector<HTMLElement>('[role="menu"]')!;
  const button = triggerButton()!;
  button.focus();

  // Keyboard Enter/Space inside PopoverMenu activates the button and pins breakdown open.
  await act(async () => {
    menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  });
  const panel = dialogPanel()!;
  expect(panel).not.toBeNull();

  // Clicking inside ResourceDetails does NOT close the parent Account PopoverMenu.
  await act(async () => {
    panel.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  });
  expect(document.body.querySelector('[role="menu"]')).not.toBeNull();
  expect(dialogPanel()).not.toBeNull();

  // Escape closes ONLY the breakdown panel, leaving Account PopoverMenu open and focusing the trigger row.
  await act(async () => {
    button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  });
  expect(dialogPanel()).toBeNull();
  expect(document.body.querySelector('[role="menu"]')).not.toBeNull();
  expect(document.activeElement).toBe(button);
});
