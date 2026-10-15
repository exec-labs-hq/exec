import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ComposerContextChips } from '../ComposerContextChips.js';

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
const render = (node: React.ReactNode) => act(async () => root.render(node));

test('glyph items render as individual chips, each with its own Remove control', async () => {
  const remove = vi.fn(); const clear = vi.fn();
  await render(<ComposerContextChips
    contextItems={[
      { id: 'canvas:1', label: 'Hero', detail: 'Hero frame', glyph: 'frame' },
      { id: 'canvas:2', label: 'Sunrise', detail: 'Sunrise image', glyph: 'image' },
    ]}
    onRemoveContextItem={remove} onContextCleared={clear}
  />);
  expect(host.textContent).toContain('Hero');
  expect(host.textContent).toContain('Sunrise');
  expect(host.textContent).not.toContain('2 findings');
  const buttons = [...host.querySelectorAll('button')];
  expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual(['Remove Hero frame', 'Remove Sunrise image']);
  await act(async () => buttons[1]!.click());
  expect(remove).toHaveBeenCalledExactlyOnceWith('canvas:2');
  expect(clear).not.toHaveBeenCalled();
});

test('items without a glyph keep the existing findings collapse', async () => {
  const clear = vi.fn();
  await render(<ComposerContextChips
    contextItems={[{ id: 'a', label: 'A', detail: 'A' }, { id: 'b', label: 'B', detail: 'B' }]}
    onContextCleared={clear}
  />);
  expect(host.textContent).toContain('2 findings');
  await act(async () => host.querySelector('button')!.click());
  expect(clear).toHaveBeenCalledOnce();
});

test('glyph chips and findings can share one row without changing each other', async () => {
  await render(<ComposerContextChips
    contextItems={[
      { id: 'a', label: 'A', detail: 'A' }, { id: 'b', label: 'B', detail: 'B' },
      { id: 'canvas:1', label: 'Hero', detail: 'Hero frame', glyph: 'frame' },
    ]}
  />);
  expect(host.textContent).toContain('2 findings');
  expect(host.textContent).toContain('Hero');
});

test('the placement glyph renders as its own chip with its own Remove control', async () => {
  const remove = vi.fn();
  await render(<ComposerContextChips
    contextItems={[{ id: 'canvas:here', label: 'Here', detail: 'Here', glyph: 'here' }]}
    onRemoveContextItem={remove}
  />);
  expect(host.textContent).toContain('Here');
  expect(host.querySelector('svg')).not.toBeNull();
  await act(async () => host.querySelector('button')!.click());
  expect(remove).toHaveBeenCalledExactlyOnceWith('canvas:here');
});
