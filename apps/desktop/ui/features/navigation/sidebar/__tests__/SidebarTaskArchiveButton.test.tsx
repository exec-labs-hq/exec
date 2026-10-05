import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { SidebarTaskArchiveButton } from '../SidebarTaskArchiveButton.js';

vi.mock('@astryxdesign/core/AlertDialog', () => ({
  AlertDialog: ({
    isOpen,
    onAction,
    onOpenChange,
  }: {
    isOpen: boolean;
    onAction: () => void;
    onOpenChange: (open: boolean) => void;
  }) =>
    isOpen ? (
      <div role="alertdialog">
        <button onClick={() => onOpenChange(false)}>Cancel</button>
        <button onClick={onAction}>Confirm archive</button>
      </div>
    ) : null,
}));

test('task archive confirms in the app, cancels safely and prevents duplicate submission', async () => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  let finish!: () => void;
  const archive = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const click = async (label: string) =>
    act(async () =>
      Array.from(host.querySelectorAll('button'))
        .find(
          (button) =>
            button.textContent === label ||
            button.getAttribute('aria-label') === label,
        )
        ?.click(),
    );
  try {
    await act(async () =>
      root.render(
        <SidebarTaskArchiveButton id="42" title="A task" onArchive={archive} />,
      ),
    );
    await click('Archive A task');
    expect(host.querySelector('[role="alertdialog"]')).not.toBeNull();
    expect(archive).not.toHaveBeenCalled();
    await click('Cancel');
    expect(archive).not.toHaveBeenCalled();
    await click('Archive A task');
    await click('Confirm archive');
    expect(archive).toHaveBeenCalledExactlyOnceWith('42');
    expect((host.querySelector('button') as HTMLButtonElement).disabled).toBe(
      true,
    );
    await click('Archive A task');
    expect(archive).toHaveBeenCalledTimes(1);
    await act(async () => finish());
    expect((host.querySelector('button') as HTMLButtonElement).disabled).toBe(
      false,
    );
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
