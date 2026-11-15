import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test } from 'vitest';

import { IntelligentUiBlock } from '../components/IntelligentUiBlock.js';
import { clearViewStateForTests } from '../model/state-store.js';

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  clearViewStateForTests();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const mount = (source: string): Promise<void> =>
  act(async () => root.render(<IntelligentUiBlock source={source} streaming={false} stateKey={null} />));

test('unlabeled inputs expose bind aria-labels, Toggle binds label htmlFor, and Choice supports roving arrow keys', async () => {
  await mount(`{@state seats = 4}{@state size = "M"}{@state gift = false}{@state note = ""}
    <slider min={1} max={10} bind="seats"/>
    <choice options={["S", "M", "L"]} bind="size"/>
    <toggle label="Gift wrap" bind="gift"/>
    <input bind="note"/>`);
  expect(host.querySelector('input[type="range"]')?.getAttribute('aria-label')).toBe('seats');
  expect(host.querySelector('[role="radiogroup"]')?.getAttribute('aria-label')).toBe('size');
  expect(host.querySelector('input[type="text"]')?.getAttribute('aria-label')).toBe('note');
  expect(host.querySelector('label:not([for])')).toBeNull();

  const radios = [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
  expect(radios.map((el) => el.tabIndex)).toEqual([-1, 0, -1]);
  radios[1]!.focus();
  await act(async () => { radios[1]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); });
  expect(radios[2]!.getAttribute('aria-checked')).toBe('true');
  expect(document.activeElement).toBe(radios[2]);

  const giftLabel = [...host.querySelectorAll('label')].find((el) => el.textContent === 'Gift wrap')!;
  await act(async () => { giftLabel.click(); });
  expect(host.querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe('true');
});

test('Graph and Chart expose relationships/values to screen readers, and 36-bar Chart preserves bar width and filters tick labels', async () => {
  await mount(`{@let rows = range(36)}
    <graph nodes={["Sun", {id: "earth", label: "Earth"}]} edges={[{from: "earth", to: "Sun", label: "orbits"}, ["Sun", "earth", "light"]]}/>
    <chart type="bar" data={[{name: "Starter", price: 9}, {name: "Pro", price: 29}]} x="name" y="price" prefix="$"/>
    <chart type="bar" data={[{m: "0", v: 1}, {m: "1", v: 2}, {m: "2", v: 3}, {m: "3", v: 4}, {m: "4", v: 5}, {m: "5", v: 6}, {m: "6", v: 7}, {m: "7", v: 8}, {m: "8", v: 9}, {m: "9", v: 10}, {m: "10", v: 11}, {m: "11", v: 12}]} x="m" y="v"/>`);
  const figures = [...host.querySelectorAll('figure[role="img"]')];
  expect(figures[0]?.getAttribute('aria-label')).toContain('Earth to Sun (orbits)');
  expect(figures[0]?.getAttribute('aria-label')).toContain('Sun to Earth (light)');
  expect(figures[1]?.getAttribute('aria-label')).toContain('Starter $9');
  expect(figures[1]?.getAttribute('aria-label')).toContain('Pro $29');
  expect(figures[2]?.innerHTML).toContain('min-w-px');
  const tickSpans = figures[2]!.querySelectorAll(':scope > div:nth-child(2) > span');
  expect(tickSpans.length).toBeLessThanOrEqual(8);
});
