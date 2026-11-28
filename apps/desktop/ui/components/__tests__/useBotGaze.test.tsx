import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test } from 'vitest';

import { BotAvatar } from '../BotAvatar.js';
import { gazeFor, useBotGaze } from '../useBotGaze.js';

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

function List(): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  useBotGaze(ref);
  return <div ref={ref}><BotAvatar preset="squircle-sky" lively seed="a" /></div>;
}

const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));

test('eyes look toward the pointer, stay inside the visor and rest when it is on the bot', () => {
  expect(gazeFor(0, 0, 0, 0)).toEqual({ x: 0, y: 0 });
  const far = gazeFor(0, 0, 1000, 0);
  expect(far.x).toBeCloseTo(1.8);
  expect(gazeFor(0, 0, -40, 0).x).toBeLessThan(0);
  expect(Math.abs(gazeFor(0, 0, -40, 0).x)).toBeLessThan(far.x);
});

test('a lively avatar follows a pointer move and lets go when the pointer leaves', async () => {
  await act(async () => root.render(<List />));
  const avatar = host.querySelector<SVGElement>('.bot-avatar[data-lively]');
  expect(avatar?.style.getPropertyValue('--bot-rhythm')).toMatch(/^-\d+ms$/);
  await act(async () => {
    document.dispatchEvent(new MouseEvent('pointermove', { clientX: 500, clientY: 0 }));
    await frame();
  });
  expect(Number.parseFloat(avatar?.style.getPropertyValue('--gaze-x') ?? '')).toBeGreaterThan(0);
  await act(async () => {
    document.documentElement.dispatchEvent(new MouseEvent('pointerleave'));
    await frame();
  });
  expect(avatar?.style.getPropertyValue('--gaze-x')).toBe('');
});

test("a still preview can opt out of motion", async () => {
  await act(async () => root.render(<BotAvatar preset="squircle-sky" lively={false} />));
  expect(host.querySelector('[data-lively]')).toBeNull();
});
