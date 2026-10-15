import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { HarnessInventoryItem, HarnessModel } from '../../../../../../../../packages/core/src/harness-host/protocol.js';
import { COMPACT_ROW_WIDTH, useCompactRow } from '../../hooks/useCompactRow.js';
import { EffortGlyph } from '../EffortGlyph.js';
import { HarnessModelPicker } from '../HarnessModelPicker.js';

let host: HTMLDivElement; let root: Root;
const observers: Array<(entries: unknown[]) => void> = [];
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  observers.length = 0;
  vi.stubGlobal('ResizeObserver', class { constructor(callback: (entries: unknown[]) => void) { observers.push(callback); } observe() {} disconnect() {} });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const resize = (width: number) => act(async () => observers.forEach((callback) => callback([{ contentRect: { width } }])));

function Probe() {
  const ref = { current: document.createElement('div') };
  return <span data-compact={String(useCompactRow(ref))} />;
}
const compactNow = () => host.querySelector('span')!.getAttribute('data-compact');

test('a row narrower than the threshold is compact and a wider one is not', async () => {
  await act(async () => root.render(<Probe />));
  expect(compactNow()).toBe('false');
  await resize(COMPACT_ROW_WIDTH - 1);
  expect(compactNow()).toBe('true');
  await resize(COMPACT_ROW_WIDTH);
  expect(compactNow()).toBe('false');
});

test('the effort glyph lights bars in proportion to the selected rung', async () => {
  const lit = async (count: number, index: number) => {
    await act(async () => root.render(<EffortGlyph count={count} index={index} />));
    return Number(host.firstElementChild!.getAttribute('data-lit'));
  };
  expect(await lit(4, 0)).toBe(1);
  expect(await lit(4, 3)).toBe(4);
  expect(await lit(3, 1)).toBeGreaterThan(await lit(3, 0));
  expect(await lit(9, 8)).toBe(5);
  expect(host.firstElementChild!.getAttribute('aria-hidden')).toBe('true');
});

const models: HarnessModel[] = [{ id: 'gpt', displayName: 'GPT-6.1-Sol', isDefault: true, defaultEffort: 'medium', efforts: [{ id: 'low' }, { id: 'medium' }, { id: 'high' }] }];
const inventory = [{ harnessId: 'codex', displayName: 'Codex', tier: 'A', capabilities: { modelSelection: 'full' } }] as unknown as HarnessInventoryItem[];
const picker = (compact: boolean) => (
  <HarnessModelPicker
    inventory={inventory} harnessId="codex" modelId="gpt" models={models} modelsLoading={false} picker={null}
    onPickerChange={() => {}} onHarnessChange={() => {}} onModelChange={() => {}} onOpenAgentSettings={() => {}} compact={compact}
  />
);
const buttons = () => [...host.querySelectorAll('button')];

test('a full row keeps the agent, model and effort as text', async () => {
  await act(async () => root.render(picker(false)));
  expect(host.textContent).toContain('Codex');
  expect(host.textContent).toContain('GPT-6.1-Sol');
  expect(host.textContent).toContain('Medium');
  expect(host.querySelector('[data-lit]')).toBeNull();
});

test('a compact row shows icons only and keeps the same accessible names', async () => {
  await act(async () => root.render(picker(true)));
  expect(buttons().map((button) => button.textContent)).toEqual(['', '']);
  expect(buttons().map((button) => button.getAttribute('aria-label'))).toEqual([
    'Selected agent: Codex',
    'Selected model: GPT-6.1-Sol, effort: Medium',
  ]);
  expect(host.querySelector('[data-lit]')!.getAttribute('data-lit')).toBe('2');
});

const tipOf = (button: HTMLElement) => document.getElementById(button.getAttribute('aria-describedby') ?? '')?.textContent;

test('each compact picker is described by a tooltip with the full text', async () => {
  await act(async () => root.render(picker(true)));
  expect(buttons().map(tipOf)).toEqual(['Codex', 'GPT-6.1-Sol, Medium effort']);
});

test('a full row adds no tooltip', async () => {
  await act(async () => root.render(picker(false)));
  expect(buttons().every((button) => button.getAttribute('aria-describedby') === null)).toBe(true);
});

test('a compact picker pair sits closer together than a full one', async () => {
  await act(async () => root.render(picker(true)));
  expect(host.firstElementChild!.className).toContain('gap-0.5');
  await act(async () => root.render(picker(false)));
  expect(host.firstElementChild!.className).toContain('gap-1');
  expect(host.firstElementChild!.className).not.toContain('gap-0.5');
});

test('a model with no effort levels shows the same meter, unlit, never a different icon', async () => {
  const plain: HarnessModel[] = [{ id: 'plain', displayName: 'Plain', isDefault: true }];
  await act(async () => root.render(
    <HarnessModelPicker
      inventory={inventory} harnessId="codex" modelId="plain" models={plain} modelsLoading={false} picker={null}
      onPickerChange={() => {}} onHarnessChange={() => {}} onModelChange={() => {}} onOpenAgentSettings={() => {}} compact
    />,
  ));
  const meter = host.querySelector('[data-lit]')!;
  expect(meter.getAttribute('data-lit')).toBe('0');
  expect(meter.querySelectorAll('.opacity-30')).toHaveLength(Number(meter.getAttribute('data-bars')));
  expect(host.querySelector('.lucide-cpu')).toBeNull();
});
