import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ComposerToolsPanel } from '../ComposerToolsPanel.js';

describe('ComposerToolsPanel', () => {
  let host: HTMLDivElement;
  let root: Root;
  const handlers = { onAddFiles: vi.fn(), onToggleSwarm: vi.fn() };
  const show = async (props: { open?: boolean; swarmOn: boolean | null; swarmDisabledReason?: string }) => {
    await act(async () => root.render(createElement(ComposerToolsPanel, {
      layout: 'docked', open: props.open ?? true, panelId: 'tools', rootRef: { current: null }, swarmOn: props.swarmOn, swarmDisabledReason: props.swarmDisabledReason, ...handlers,
    })));
  };
  const rows = () => [...host.querySelectorAll('[role="menuitem"], [role="menuitemcheckbox"]')];

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    vi.clearAllMocks();
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it('shows nothing while closed', async () => {
    await show({ open: false, swarmOn: false });
    expect(host.querySelector('[role="menu"]')).toBeNull();
  });

  it('offers exactly two rows, with no switch control: files and images, and Swarm', async () => {
    await show({ swarmOn: false });
    expect(rows().map((row) => row.querySelector('span')?.textContent)).toEqual(['Add files & images', 'Swarm']);
    expect(host.querySelector('[role="switch"], input')).toBeNull();
  });

  it('offers only files where the chat has no Swarm switch', async () => {
    await show({ swarmOn: null });
    expect(rows()).toHaveLength(1);
  });

  it('marks the Swarm row only while Swarm is on', async () => {
    await show({ swarmOn: false });
    expect(rows()[1]!.getAttribute('aria-checked')).toBe('false');
    expect(rows()[1]!.querySelector('svg.text-primary')).toBeNull();
    await show({ swarmOn: true });
    expect(rows()[1]!.getAttribute('aria-checked')).toBe('true');
    expect(rows()[1]!.querySelector('svg.text-primary')).not.toBeNull();
  });

  it('sends each row to its own action', async () => {
    await show({ swarmOn: false });
    await act(async () => (rows()[0] as HTMLButtonElement).click());
    expect(handlers.onAddFiles).toHaveBeenCalledOnce();
    expect(handlers.onToggleSwarm).not.toHaveBeenCalled();
    await act(async () => (rows()[1] as HTMLButtonElement).click());
    expect(handlers.onToggleSwarm).toHaveBeenCalledOnce();
  });

  it('disables Swarm while explaining why without disabling attachments', async () => {
    await show({ swarmOn: false, swarmDisabledReason: 'This agent cannot use Exec tools.' });
    expect((rows()[1] as HTMLButtonElement).disabled).toBe(true);
    expect(rows()[1]!.textContent).toContain('This agent cannot use Exec tools.');
    expect((rows()[0] as HTMLButtonElement).disabled).toBe(false);
  });
});
