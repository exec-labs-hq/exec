import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryHeader } from '../components/MemoryHeader.js';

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

describe('MemoryHeader', () => {
  it('aligns the page identity to the left and keeps project and processing controls out of the header', async () => {
    await act(async () => root.render(<MemoryHeader onOpenSources={vi.fn()} />));

    const header = host.querySelector('header');
    expect(header?.className).toContain('items-start');
    expect(header?.className).toContain('text-left');
    expect(header?.textContent).toContain('Memory');
    expect(header?.textContent).toContain('Lessons your coding agents can use.');
    expect(header?.textContent).toContain('Sources');
    expect(header?.textContent).not.toMatch(/processing|attention|project/i);
  });

  it('opens Sources without exposing a global sync action', async () => {
    const onOpenSources = vi.fn();
    await act(async () => root.render(<MemoryHeader onOpenSources={onOpenSources} />));

    const sources = Array.from(host.querySelectorAll('button')).find((button) => button.textContent?.includes('Sources'));
    expect(sources).toBeDefined();
    expect(host.textContent).not.toContain('Sync now');
    await act(async () => sources?.click());
    expect(onOpenSources).toHaveBeenCalledOnce();
  });
});
