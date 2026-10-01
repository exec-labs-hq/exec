import { useState, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryConfirmDialog } from '../components/MemoryConfirmDialog.js';
import { RestoreTargetDialog } from '../components/RestoreTargetDialog.js';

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

function ConfirmHarness({ onCancel }: { onCancel: () => void }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" onClick={() => setOpen(true)}>Open archive</button>
    <MemoryConfirmDialog
      isOpen={open}
      title="Archive this memory?"
      description="You can restore it."
      confirmLabel="Archive"
      isDanger={false}
      onConfirm={() => {}}
      onCancel={() => { onCancel(); setOpen(false); }}
    />
  </>;
}

function RestoreHarness({ onDismiss }: { onDismiss: () => void }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" onClick={() => setOpen(true)}>Open restore</button>
    <RestoreTargetDialog
      isOpen={open}
      targetTitle="Old lesson"
      onRestore={() => {}}
      onKeepArchived={() => {}}
      onDismiss={() => { onDismiss(); setOpen(false); }}
    />
  </>;
}

describe('Memory dialogs keyboard behavior', () => {
  it('focuses the archive dialog, closes on Escape, and restores trigger focus', async () => {
    const onCancel = vi.fn();
    await act(async () => root.render(<ConfirmHarness onCancel={onCancel} />));
    const trigger = host.querySelector<HTMLButtonElement>('button')!;
    trigger.focus();
    await act(async () => trigger.click());
    const dialog = host.querySelector('dialog');
    expect(dialog).not.toBeNull();
    expect(dialog?.contains(document.activeElement)).toBe(true);
    await act(async () => document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(onCancel).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(trigger);
  });

  it('focuses the restore dialog, closes on Escape, and restores trigger focus', async () => {
    const onDismiss = vi.fn();
    await act(async () => root.render(<RestoreHarness onDismiss={onDismiss} />));
    const trigger = host.querySelector<HTMLButtonElement>('button')!;
    trigger.focus();
    await act(async () => trigger.click());
    const dialog = host.querySelector('dialog');
    expect(dialog).not.toBeNull();
    expect(dialog?.contains(document.activeElement)).toBe(true);
    await act(async () => document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(onDismiss).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(trigger);
  });
});
