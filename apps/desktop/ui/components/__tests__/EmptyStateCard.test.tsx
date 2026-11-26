import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { EmptyStateCard } from '../EmptyStateCard.js';

vi.mock('@astryxdesign/core/Icon', () => ({
  Icon: ({ size }: { size?: string }) => <span data-icon={size ?? 'default'} />,
}));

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

test('EmptyStateCard renders hero variant with dashed border and hover classes', async () => {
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
  expect(host.innerHTML).not.toContain('text-muted-foreground/80');
  expect(host.innerHTML).not.toContain('group-hover:bg-muted');
});

test('EmptyStateCard renders slot variant and handles click', async () => {
  const onClick = vi.fn();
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
  expect(button.className).toContain('interactive-card');
  expect(button.className).toContain('cursor-pointer');

  await act(async () => button.click());
  expect(onClick).toHaveBeenCalledTimes(1);
});

test('EmptyStateCard slot variant without onClick renders a static div without button or interactive-card affordances', async () => {
  await act(async () => root.render(
    <EmptyStateCard
      variant="slot"
      icon={() => null}
      title="No workspace configured"
      description="Add a folder to get started"
    />,
  ));

  expect(host.querySelector('button')).toBeNull();
  const card = host.firstElementChild as HTMLElement;
  expect(card.tagName).toBe('DIV');
  expect(card.className).not.toContain('interactive-card');
  expect(card.className).not.toContain('cursor-pointer');
  expect(host.innerHTML).not.toContain('text-muted-foreground/80');
  expect(host.innerHTML).not.toContain('text-muted-foreground/70');
  expect(host.innerHTML).not.toContain('group-hover:bg-muted');
});

test('EmptyStateCard renders compact variant', async () => {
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
  expect(host.innerHTML).not.toContain('text-muted-foreground/80');
});

test('EmptyStateCard compact variant renders a horizontal icon-and-copy row with action stacked below', async () => {
  await act(async () => root.render(
    <EmptyStateCard
      variant="compact"
      icon={() => null}
      title="No matching media"
      description="Try a different search or filter."
      action={<button type="button">Clear filters</button>}
    />,
  ));

  const card = host.firstElementChild as HTMLElement;
  expect(card.className).toContain('flex-col');
  expect(card.children).toHaveLength(2);

  const headerRow = card.children[0] as HTMLElement;
  const actionRow = card.children[1] as HTMLElement;
  expect(headerRow.className).toContain('flex');
  expect(headerRow.className).toContain('w-full');
  expect(headerRow.textContent).toContain('No matching media');
  expect(headerRow.textContent).toContain('Try a different search or filter.');
  expect(headerRow.querySelector('button')).toBeNull();

  expect(actionRow.getAttribute('data-slot')).toBe('empty-state-action');
  expect(actionRow.querySelector('button')?.textContent).toBe('Clear filters');
});
