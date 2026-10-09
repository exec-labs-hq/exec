import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EvidenceList } from '../components/EvidenceList.js';
import type { MemoryEvidenceItem } from '../model/types.js';

const item = (n: number): MemoryEvidenceItem => ({
  id: `ev${n}`, summary: 'Writer evidence', excerpt: `excerpt number ${n}`, role: 'assistant', occurred_at: 1_710_000_000 + n,
});
const items = (count: number) => Array.from({ length: count }, (_, n) => item(n + 1));

let host: HTMLDivElement;
let root: Root;
const shown = () => (host.textContent?.match(/excerpt number \d+/g) ?? []).length;
const more = () => Array.from(host.querySelectorAll('button')).find((b) => /^Show \d+ more$/.test(b.textContent ?? ''));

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

describe('Evidence shows a few excerpts first', () => {
  it('shows the first five and says how many more exist', async () => {
    await act(async () => root.render(<EvidenceList evidence={items(12)} />));
    expect(shown()).toBe(5);
    expect(host.textContent).toContain('12 excerpts');
    expect(more()?.textContent).toBe('Show 5 more');
  });

  it('reveals the next page each time and stops when everything is shown', async () => {
    await act(async () => root.render(<EvidenceList evidence={items(12)} />));
    await act(async () => more()?.click());
    expect(shown()).toBe(10);
    expect(more()?.textContent).toBe('Show 2 more');
    await act(async () => more()?.click());
    expect(shown()).toBe(12);
    expect(more()).toBeUndefined();
  });

  it('offers nothing when the list already fits', async () => {
    await act(async () => root.render(<EvidenceList evidence={items(5)} />));
    expect(shown()).toBe(5);
    expect(more()).toBeUndefined();
  });

  it('keeps what was revealed when the list is reloaded with the same excerpts', async () => {
    await act(async () => root.render(<EvidenceList evidence={items(12)} />));
    await act(async () => more()?.click());
    await act(async () => root.render(<EvidenceList evidence={items(12)} />));
    expect(shown()).toBe(10);
  });
});
