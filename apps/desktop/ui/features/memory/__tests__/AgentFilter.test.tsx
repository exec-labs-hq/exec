import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentFilter } from '../components/AgentFilter.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe('AgentFilter', () => {
  it('shows the current agent and picks another from a listbox', async () => {
    const onChange = vi.fn();
    await act(async () => root.render(<AgentFilter value="all" onChange={onChange} />));
    const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="Filter by agent: All agents"]');
    expect(trigger?.getAttribute('aria-expanded')).toBe('false');
    await act(async () => trigger?.click());
    const option = Array.from(host.querySelectorAll<HTMLElement>('[role="option"]')).find((item) => item.textContent === 'Codex');
    expect(option).toBeDefined();
    await act(async () => option?.click());
    expect(onChange).toHaveBeenCalledWith('codex');
    expect(host.querySelector('[role="listbox"]')).toBeNull();
  });

  it('marks the selected agent and closes on Escape', async () => {
    await act(async () => root.render(<AgentFilter value="codex" onChange={vi.fn()} />));
    await act(async () => host.querySelector<HTMLButtonElement>('button')?.click());
    expect(host.querySelector('[role="option"][aria-selected="true"]')?.textContent).toBe('Codex');
    await act(async () => {
      host.querySelector('[role="listbox"]')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(host.querySelector('[role="listbox"]')).toBeNull();
  });
});
