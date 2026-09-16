import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { AnchoredPopover } from '../LoopAnchoredPopover.js';
import { OverflowMenu } from '../LoopOverflowMenu.js';
import { Pill, SearchField } from '../LoopSurfaceControls.js';

const here = dirname(fileURLToPath(import.meta.url));
const read = (path: string): string => readFileSync(resolve(here, path), 'utf8');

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
  await act(async () => dialog?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  expect(onClose).toHaveBeenCalledOnce();
});

test('final surface leaves are console- and IPC-facade-free', () => {
  for (const path of [
    '../LoopAnchoredPopover.tsx',
    '../LoopOverflowMenu.tsx',
    '../LoopSurfaceCards.tsx',
    '../LoopSurfaceControls.tsx',
    '../LoopSurfaceLayout.tsx',
    '../LoopSurfaceState.tsx',
  ]) {
    const source = read(path);
    expect(source).not.toContain('console/');
  }
});
