import { act, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { SettingsGlyph, UsageGlyph } from '../../icons/index.js';
import { PopoverMenu, PopoverMenuRow, type MenuPosition } from '../PopoverMenu.js';

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.body.querySelectorAll('[role="menu"]').forEach((node) => node.remove());
});

test('renders header and footer, traps Tab/Shift+Tab, honors keepOpen, and restores focus appropriately', async () => {
  const onKeepOpen = vi.fn();
  const onCloseAction = vi.fn();
  const externalInput = document.createElement('input');
  document.body.append(externalInput);

  function Harness({ moveFocusElsewhere = false }: { moveFocusElsewhere?: boolean }): React.JSX.Element {
    const [target, setTarget] = useState<MenuPosition | null>(null);
    const triggerRef = useRef<HTMLButtonElement>(null);
    return (
      <button ref={triggerRef} type="button" data-testid="trigger" onClick={() => setTarget({ x: 20, y: 20 })}>
        Open
        <PopoverMenu
          target={target}
          width={220}
          ariaLabel="Test menu"
          trigger={() => triggerRef.current}
          onDismiss={() => setTarget(null)}
          header={<div data-testid="menu-header">Header slot</div>}
          footer={<div data-testid="menu-footer">Footer slot</div>}
        >
          <PopoverMenuRow
            label="Stay open"
            icon={SettingsGlyph}
            keepOpen
            onClick={onKeepOpen}
          />
          <PopoverMenuRow
            label="Run and close"
            icon={UsageGlyph}
            keepOpen={false}
            onClick={() => {
              onCloseAction();
              if (moveFocusElsewhere) externalInput.focus();
            }}
          />
        </PopoverMenu>
      </button>
    );
  }

  try {
    await act(async () => root.render(<Harness />));
    const trigger = host.querySelector<HTMLButtonElement>('[data-testid="trigger"]')!;
    trigger.focus();
    await act(async () => trigger.click());

    const menu = document.body.querySelector<HTMLDivElement>('[role="menu"]')!;
    expect(menu).not.toBeNull();
    expect(menu.querySelector('[data-testid="menu-header"]')?.textContent).toBe('Header slot');
    expect(menu.querySelector('[data-testid="menu-footer"]')?.textContent).toBe('Footer slot');
    expect(document.activeElement?.textContent).toContain('Stay open');

    // Tab and Shift+Tab trap focus inside menu items.
    await act(async () => {
      menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    });
    expect(document.activeElement?.textContent).toContain('Run and close');

    await act(async () => {
      menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
    });
    expect(document.activeElement?.textContent).toContain('Stay open');

    // keepOpen row keeps the menu open.
    const items = menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]');
    await act(async () => items[0]?.click());
    expect(onKeepOpen).toHaveBeenCalledOnce();
    expect(document.body.querySelector('[role="menu"]')).not.toBeNull();

    // Non-keepOpen row dismisses and restores focus to trigger when focus did not move elsewhere.
    await act(async () => items[1]?.click());
    expect(onCloseAction).toHaveBeenCalledOnce();
    expect(document.body.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);

    // Reopen and verify action that moves focus elsewhere keeps focus on externalInput.
    await act(async () => root.render(<Harness moveFocusElsewhere />));
    await act(async () => trigger.click());
    const reopenedItems = document.body.querySelectorAll<HTMLButtonElement>('[role="menu"] [role="menuitem"]');
    await act(async () => reopenedItems[1]?.click());
    expect(document.activeElement).toBe(externalInput);
  } finally {
    externalInput.remove();
  }
});

test('does not steal focus back to the first item when parent re-renders with a new target object while open', async () => {
  function Harness({ tick }: { tick: number }): React.JSX.Element {
    const triggerRef = useRef<HTMLButtonElement>(null);
    return (
      <div>
        <button ref={triggerRef} type="button">Trigger {tick}</button>
        <PopoverMenu
          target={{ x: 16, y: 16 }}
          width={200}
          ariaLabel="Stable focus menu"
          trigger={() => triggerRef.current}
          onDismiss={vi.fn()}
        >
          <PopoverMenuRow label="First" icon={SettingsGlyph} onClick={vi.fn()} />
          <PopoverMenuRow label={`Second ${tick}`} icon={UsageGlyph} onClick={vi.fn()} />
        </PopoverMenu>
      </div>
    );
  }

  await act(async () => root.render(<Harness tick={1} />));
  const menu = document.body.querySelector<HTMLDivElement>('[role="menu"]')!;
  await act(async () => {
    menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
  });
  expect(document.activeElement?.textContent).toContain('Second 1');

  await act(async () => root.render(<Harness tick={2} />));
  expect(document.activeElement?.textContent).toContain('Second 2');
});
