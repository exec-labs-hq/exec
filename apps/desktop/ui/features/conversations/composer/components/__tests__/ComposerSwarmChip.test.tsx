import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { ComposerSwarmChip } from '../ComposerSwarmChip.js';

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
});

it('is named for what choosing it does and turns Swarm off when chosen', async () => {
  const onDisable = vi.fn();
  await act(async () => root.render(createElement(ComposerSwarmChip, { onDisable })));
  const chip = host.querySelector('button')!;
  expect(chip.getAttribute('aria-label')).toBe('Turn off Swarm');
  await act(async () => chip.click());
  expect(onDisable).toHaveBeenCalledOnce();
});

it('rests as the icon alone and opens into the word and a close mark on hover and keyboard focus, never by script', async () => {
  await act(async () => root.render(createElement(ComposerSwarmChip, { onDisable: vi.fn() })));
  const chip = host.querySelector('button')!;
  expect(chip.className).toContain('group');
  const [, icon, label, close] = Array.from(chip.children);
  expect(icon!.querySelector('svg')).not.toBeNull();
  expect(label!.textContent).toBe('Swarm');
  for (const part of [label!, close!]) {
    expect(part.className).toMatch(/opacity-0/);
    expect(part.className).toMatch(/group-hover:opacity-100/);
    expect(part.className).toMatch(/group-focus-visible:opacity-100/);
  }
});

it('opens over its neighbours from a fixed slot, so the picker row never shifts', async () => {
  await act(async () => root.render(createElement(ComposerSwarmChip, { onDisable: vi.fn() })));
  const slot = host.firstElementChild!;
  expect(slot.className).toMatch(/\brelative\b.*\bsize-6\b.*\bshrink-0\b/);
  expect(slot.querySelector('button')!.className).toMatch(/\babsolute\b.*\bright-0\b/);
});

it('keeps its saved ON state visible but disables changes with the availability reason', async () => {
  const onDisable = vi.fn();
  await act(async () => root.render(createElement(ComposerSwarmChip, { onDisable, disabledReason: 'Delegation is off in Settings.' })));
  const chip = host.querySelector('button')!;
  expect(chip.disabled).toBe(true);
  expect(chip.title).toBe('Delegation is off in Settings.');
  await act(async () => chip.click());
  expect(onDisable).not.toHaveBeenCalled();
});
