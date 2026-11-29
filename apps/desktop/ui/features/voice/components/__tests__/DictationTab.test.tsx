import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const dictationAct = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('../../../../platform/tauri/dictation.js', () => ({ dictationAct }));

import { DictationTab } from '../DictationTab.js';

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  dictationAct.mockClear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test('the tab is the voice launcher box in the chosen corner, with an icon and no text', async () => {
  await act(async () => root.render(<DictationTab pill="listening" corner="top-left" />));
  const box = host.querySelector('.voice-launcher');
  expect(box?.getAttribute('data-corner')).toBe('top-left');
  expect(box?.textContent).toBe('');
  expect(host.querySelector('button')).toBeNull();
  expect(host.querySelector('[role="status"]')?.textContent).toContain('Dictating');
});

test('after a failure the tab is a button that tries again', async () => {
  await act(async () => root.render(<DictationTab pill="failed" corner="bottom-right" />));
  await act(async () => host.querySelector('button')?.click());
  expect(dictationAct).toHaveBeenCalledWith('retry');
});

test('a copied or pasted take is shown without a button', async () => {
  for (const pill of ['no_field', 'inserted', 'transcribing'] as const) {
    await act(async () => root.render(<DictationTab pill={pill} corner="bottom-right" />));
    expect(host.querySelector('button')).toBeNull();
  }
});
