import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { SideDrawer } from '../../../../components/SideDrawer.js';
import { AnchoredPopover } from '../LoopAnchoredPopover.js';
import { OverflowMenu } from '../LoopOverflowMenu.js';
import { LoopsNotice } from '../LoopsNotice.js';
import { Pill, SearchField } from '../LoopSurfaceControls.js';
import { LoopTimeControl } from '../LoopTimeControl.js';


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
  document.body.querySelectorAll('[role="menu"], [role="dialog"]').forEach((node) => node.remove());
});

test('preserves controlled selector semantics and keyboard menu return-to-trigger behavior', async () => {
  const onSelect = vi.fn();
  const onChange = vi.fn();
  const first = vi.fn();
  const second = vi.fn();
  await act(async () => {
    root.render(
      <>
        <Pill label="Schedule" selected onSelect={onSelect} role="radio" />
        <SearchField value="daily" label="Search Loops" placeholder="Search" onChange={onChange} />
        <OverflowMenu label="Loop actions" items={[
          { id: 'first', label: 'First', onSelect: first },
          { id: 'second', label: 'Second', onSelect: second },
        ]} />
      </>,
    );
  });

  const selector = host.querySelector<HTMLButtonElement>('[role="radio"]');
  expect(selector?.getAttribute('aria-checked')).toBe('true');
  await act(async () => selector?.click());
  expect(onSelect).toHaveBeenCalledOnce();
  const input = host.querySelector<HTMLInputElement>('input')!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, 'nightly');
  await act(async () => input.dispatchEvent(new Event('input', { bubbles: true })));
  expect(onChange).toHaveBeenCalledWith('nightly');

  const trigger = host.querySelector<HTMLButtonElement>('[aria-label="Loop actions"]');
  await act(async () => trigger?.click());
  const menu = document.body.querySelector<HTMLDivElement>('[role="menu"]');
  expect(document.activeElement?.textContent).toBe('First');
  await act(async () => menu?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
  expect(document.activeElement?.textContent).toBe('Second');
  await act(async () => menu?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  expect(document.activeElement).toBe(trigger);
});

test('preserves Escape dismissal for anchored compact editors', async () => {
  const onClose = vi.fn();
  await act(async () => {
    root.render(
      <AnchoredPopover open anchor={{ current: null }} label="Schedule editor" width={240} onClose={onClose}>
        <span>Editor</span>
      </AnchoredPopover>,
    );
  });
  const dialog = document.body.querySelector<HTMLDivElement>('[role="dialog"]');
  expect(dialog?.textContent).toBe('Editor');
  await act(async () => dialog?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
  expect(onClose).toHaveBeenCalledOnce();
});

test('Escape on an open Choose a time popover closes only the popover and preserves the drawer draft', async () => {
  vi.useFakeTimers();
  try {
    const onCancel = vi.fn();
    function Harness(): React.JSX.Element {
      const [name, setName] = useState('Nightly triage');
      const [time, setTime] = useState('09:00');
      return (
        <div className="relative">
          <SideDrawer label="New Loop" maxWidth={620} initialFocus="input" onClose={onCancel}>
            <input aria-label="Loop name" value={name} onChange={(event) => setName(event.target.value)} />
            <LoopTimeControl value={time} onChange={setTime} />
          </SideDrawer>
          <LoopsNotice text="Saved template" onDismiss={() => undefined} />
        </div>
      );
    }

    await act(async () => {
      root.render(<Harness />);
    });
    act(() => {
      vi.advanceTimersByTime(50);
    });

    const trigger = host.querySelector<HTMLButtonElement>('[aria-label="Time, currently 09:00"]')!;
    act(() => {
      trigger.focus();
      trigger.click();
    });
    expect(document.activeElement).toBe(trigger);
    expect(document.body.querySelector('[aria-label="Choose a time"]')).not.toBeNull();

    // Case 1: focus is still on the trigger button immediately after opening.
    act(() => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
      vi.advanceTimersByTime(400);
    });
    expect(document.body.querySelector('[aria-label="Choose a time"]')).toBeNull();
    expect(onCancel).not.toHaveBeenCalled();
    expect(host.querySelector<HTMLInputElement>('input')?.value).toBe('Nightly triage');

    // Case 2: focus moved inside the portaled Choose a time popover.
    act(() => {
      trigger.click();
    });
    const popover = document.body.querySelector<HTMLElement>('[aria-label="Choose a time"]')!;
    const hourTen = [...popover.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(
      (btn) => btn.textContent === '10',
    )!;
    act(() => {
      hourTen.focus();
      hourTen.click();
    });
    expect(document.activeElement).toBe(hourTen);

    act(() => {
      hourTen.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
      vi.advanceTimersByTime(400);
    });
    expect(document.body.querySelector('[aria-label="Choose a time"]')).toBeNull();
    expect(onCancel).not.toHaveBeenCalled();
    const updatedTrigger = host.querySelector<HTMLButtonElement>('[aria-label="Time, currently 10:00"]')!;
    expect(updatedTrigger).not.toBeNull();
    expect(document.activeElement).toBe(updatedTrigger);
    expect(host.querySelector<HTMLInputElement>('input')?.value).toBe('Nightly triage');
    expect(host.textContent).toContain('Saved template');
    expect(host.querySelector('aside')?.parentElement?.classList.contains('z-20')).toBe(true);
    expect(host.lastElementChild?.lastElementChild?.classList.contains('z-30')).toBe(true);

    // Pressing Escape again once the popover is closed now dismisses the drawer.
    act(() => {
      updatedTrigger.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
      vi.advanceTimersByTime(400);
    });
    expect(onCancel).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});
