import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { EmptyStateCard } from '../EmptyStateCard.js';

vi.mock('@astryxdesign/core/Icon', () => ({
  Icon: ({ size }: { size?: string }) => <span data-icon={size ?? 'default'} />,
}));

test('EmptyStateCard renders hero variant with dashed border and hover classes', async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);

  try {
    await act(async () => root.render(
      <EmptyStateCard
        variant="hero"
        icon={() => null}
        title="No items found"
        description="Try creating one or modifying your filters."
        action={<button>Create item</button>}
      />,
    ));

    expect(host.textContent).toContain('No items found');
    expect(host.textContent).toContain('Try creating one or modifying your filters.');
    expect(host.textContent).toContain('Create item');
    const card = host.firstElementChild as HTMLElement;
    expect(card.className).toContain('border-dashed');
    expect(card.className).toContain('rounded-card');
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

test('EmptyStateCard renders slot variant and handles click', async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const onClick = vi.fn();
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);

  try {
    await act(async () => root.render(
      <EmptyStateCard
        variant="slot"
        icon={() => null}
        title="New workspace"
        description="Create an isolated worktree"
        onClick={onClick}
      />,
    ));

    const button = host.querySelector<HTMLButtonElement>('button')!;
    expect(button).not.toBeNull();
    expect(button.textContent).toContain('New workspace');
    expect(button.textContent).toContain('Create an isolated worktree');
    expect(button.className).toContain('border-dashed');
    expect(button.className).toContain('rounded-sm');

    await act(async () => button.click());
    expect(onClick).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

test('EmptyStateCard renders compact variant', async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);

  try {
    await act(async () => root.render(
      <EmptyStateCard
        variant="compact"
        title="No members yet"
        description="Invite teammates to get started."
      />,
    ));

    expect(host.textContent).toContain('No members yet');
    expect(host.textContent).toContain('Invite teammates to get started.');
    const card = host.firstElementChild as HTMLElement;
    expect(card.className).toContain('border-dashed');
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
