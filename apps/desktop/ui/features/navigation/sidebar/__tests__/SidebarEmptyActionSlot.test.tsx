import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { SidebarEmptyActionSlot } from '../SidebarEmptyActionSlot.js';

vi.mock('@astryxdesign/core/Icon', () => ({
  Icon: ({ size }: { size?: string }) => <span data-icon={size ?? 'default'} />,
}));

test('SidebarEmptyActionSlot renders title, description, icon and triggers onClick', async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const onClick = vi.fn();
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);

  try {
    await act(async () => root.render(
      <SidebarEmptyActionSlot
        title="New workspace"
        description="Create an isolated worktree"
        ariaLabel="Create work tree in test"
        onClick={onClick}
      />,
    ));

    const button = host.querySelector<HTMLButtonElement>('[aria-label="Create work tree in test"]')!;
    expect(button).not.toBeNull();
    expect(button.textContent).toContain('New workspace');
    expect(button.textContent).toContain('Create an isolated worktree');
    expect(button.querySelector('kbd')).toBeNull();
    expect(button.className).toContain('border-dashed');
    expect(button.querySelector('[data-icon="xsm"]')).not.toBeNull();

    await act(async () => button.click());
    expect(onClick).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

test('SidebarEmptyActionSlot supports custom icon', async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);

  try {
    await act(async () => root.render(
      <SidebarEmptyActionSlot
        icon={<span data-testid="custom-icon" />}
        title="Custom Slot"
        description="Custom description"
        ariaLabel="Custom slot"
        onClick={vi.fn()}
      />,
    ));

    expect(host.querySelector('[data-testid="custom-icon"]')).not.toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
