import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { guardToastExit } from '../toast-exit-guard.js';

async function mount(rows: string, toast = true): Promise<HTMLElement> {
  const el = document.createElement('div');
  el.style.gridTemplateRows = rows;
  if (toast) el.setAttribute('data-toast-id', 'astryx-toast-2');
  document.body.append(el);
  await Promise.resolve(); // let the MutationObserver deliver
  return el;
}

describe('guardToastExit', () => {
  let release: () => void;
  beforeEach(() => { vi.useFakeTimers(); release = guardToastExit(document); });
  afterEach(() => { release(); vi.useRealTimers(); document.body.innerHTML = ''; });

  it('finishes the exit of a toast that was dismissed before it ever opened', async () => {
    const el = await mount('0px');
    const ended = vi.fn((event: Event) => (event as unknown as { propertyName: string }).propertyName);
    el.addEventListener('transitionend', ended);
    vi.advanceTimersByTime(499);
    expect(ended).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2);
    expect(ended).toHaveBeenCalledTimes(1);
    expect(ended).toHaveReturnedWith('grid-template-rows');
  });

  it('also finds a toast row inside a larger subtree that is added at once', async () => {
    const host = document.createElement('div');
    const row = document.createElement('div');
    row.setAttribute('data-toast-id', 'astryx-toast-3');
    row.style.gridTemplateRows = '0px';
    host.append(row);
    document.body.append(host);
    await Promise.resolve();
    const ended = vi.fn();
    row.addEventListener('transitionend', ended);
    vi.advanceTimersByTime(600);
    expect(ended).toHaveBeenCalledTimes(1);
  });

  it('leaves an open row, a non-toast element, and a removed row alone', async () => {
    const open = await mount('111px');
    const other = await mount('0px', false);
    const removed = await mount('0px');
    const ended = vi.fn();
    for (const el of [open, other, removed]) el.addEventListener('transitionend', ended);
    removed.remove();
    vi.advanceTimersByTime(1000);
    expect(ended).not.toHaveBeenCalled();
  });

  it('stops watching once released', async () => {
    const el = await mount('0px');
    const ended = vi.fn();
    el.addEventListener('transitionend', ended);
    release();
    vi.advanceTimersByTime(1000);
    expect(ended).not.toHaveBeenCalled();
  });
});
