import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ComposerSwarmPort } from '../../model/composer-ports.js';
import { useComposerTools } from '../useComposerTools.js';

const pickAttachments = vi.fn();
vi.mock('../../../../../platform/tauri/attachments/picker.js', () => ({ pickAttachments: () => pickAttachments() }));

describe('useComposerTools', () => {
  let host: HTMLDivElement;
  let root: Root;
  let tools: ReturnType<typeof useComposerTools>;
  const addPaths = vi.fn();
  const onError = vi.fn();
  const onChange = vi.fn();
  const clearError = vi.fn();
  const port = (overrides: Partial<ComposerSwarmPort> = {}): ComposerSwarmPort =>
    ({ enabled: false, onChange, applyToSession: vi.fn(), error: null, clearError, ...overrides });

  function Probe({ port }: { port: ComposerSwarmPort | undefined }): null {
    tools = useComposerTools({ addPaths, swarm: port, onError });
    return null;
  }
  const show = async (swarm: ComposerSwarmPort | null = port()) => {
    await act(async () => root.render(createElement(Probe, { port: swarm ?? undefined })));
  };

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    vi.clearAllMocks();
    pickAttachments.mockResolvedValue([]);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it('opens and closes with the button, and closes on Escape', async () => {
    await show();
    await act(async () => tools.button.onToggle());
    expect(tools.panel.open).toBe(true);
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
    expect(tools.panel.open).toBe(false);
  });

  it('closes when the person clicks anywhere else', async () => {
    await show();
    await act(async () => tools.button.onToggle());
    await act(async () => { document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })); });
    expect(tools.panel.open).toBe(false);
  });

  it('attaches the chosen files, and attaches nothing when the chooser is cancelled', async () => {
    await show();
    pickAttachments.mockResolvedValueOnce(['/Users/me/spec.pdf']);
    await act(async () => tools.panel.onAddFiles());
    expect(addPaths).toHaveBeenCalledWith(['/Users/me/spec.pdf']);
    addPaths.mockClear();
    await act(async () => tools.panel.onAddFiles());
    expect(addPaths).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  it('says so when the chooser cannot open', async () => {
    pickAttachments.mockRejectedValueOnce(new Error('no window'));
    await show();
    await act(async () => tools.panel.onAddFiles());
    expect(onError).toHaveBeenCalledWith({ title: "Couldn't add files", message: 'The file chooser could not open. Try again.', text: '' });
  });

  it('chooses Swarm from the menu and closes it, because the chip is the confirmation', async () => {
    await show();
    await act(async () => tools.button.onToggle());
    await act(async () => tools.panel.onToggleSwarm());
    expect(onChange).toHaveBeenCalledWith(true);
    expect(tools.panel.open).toBe(false);
  });

  it('chooses Swarm off from the menu while it is on', async () => {
    await show(port({ enabled: true }));
    await act(async () => tools.panel.onToggleSwarm());
    expect(onChange).toHaveBeenCalledWith(false);
  });

  it('gives the chip a way to turn Swarm off only while it is on', async () => {
    await show(port({ enabled: false }));
    expect(tools.disableSwarm).toBeUndefined();
    await show(port({ enabled: true }));
    tools.disableSwarm!();
    expect(onChange).toHaveBeenCalledWith(false);
    await show(null);
    expect(tools.disableSwarm).toBeUndefined();
    expect(tools.panel.swarmOn).toBeNull();
  });

  it('reports a Swarm change that was not saved, and lets it be dismissed', async () => {
    await show(port({ error: 'Your choice was not saved. Try again.' }));
    expect(tools.swarmError).toEqual({ title: "Couldn't change Swarm", message: 'Your choice was not saved. Try again.', text: '' });
    tools.dismissSwarmError();
    expect(clearError).toHaveBeenCalledOnce();
    await show(port());
    expect(tools.swarmError).toBeNull();
  });

  it('keeps a disabled switch visible with its plain reason and refuses the menu action', async () => {
    await show(port({ disabledReason: 'Delegation is off in Settings.' } as Partial<ComposerSwarmPort>));
    await act(async () => tools.panel.onToggleSwarm());
    expect(onChange).not.toHaveBeenCalled();
    expect(tools.panel).toHaveProperty('swarmDisabledReason', 'Delegation is off in Settings.');
  });
});
