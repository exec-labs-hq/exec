import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test } from 'vitest';

import { isScreenGesture, screenArea, type ScreenTool } from '../model/screen-practice.js';
import { useScreenPractice } from '../runtime/useScreenPractice.js';

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

test('an area dragged in reverse has the same bounds as the forward drag', () => {
  expect(screenArea([[94, 46], [4, 8]])).toEqual({ x: 4, y: 8, width: 90, height: 38 });
  expect(isScreenGesture('area', [[94, 46], [4, 8]])).toBe(true);
  expect(isScreenGesture('area', [[94, 46], [94, 8]])).toBe(false);
});

test('a click or pointer jitter is not a pencil drawing', () => {
  expect(isScreenGesture('pencil', [[20, 20], [21, 21], [20, 21]])).toBe(false);
  expect(isScreenGesture('pencil', [[20, 20], [24, 28], [30, 20]])).toBe(true);
});

test('useScreenPractice defaults to pencil, syncs hydrated initialTool before manual pick, and preserves manual pick', async () => {
  let current!: { tool: ScreenTool; select: (next: ScreenTool) => void };
  function Probe({ initialTool }: { initialTool?: ScreenTool }): null {
    current = useScreenPractice(initialTool);
    return null;
  }
  const host = document.createElement('div');
  const root = createRoot(host);
  await act(async () => { root.render(createElement(Probe)); });
  expect(current.tool).toBe('pencil');

  // Late settings load before user interaction updates tool to 'area'.
  await act(async () => { root.render(createElement(Probe, { initialTool: 'area' })); });
  expect(current.tool).toBe('area');

  // Explicit manual pick locks out later initialTool prop updates.
  await act(async () => { current.select('pencil'); });
  expect(current.tool).toBe('pencil');
  await act(async () => { root.render(createElement(Probe, { initialTool: 'area' })); });
  expect(current.tool).toBe('pencil');

  await act(async () => { root.unmount(); });
});
