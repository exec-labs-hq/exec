import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { WorkspaceTabItem } from '../WorkspaceTabItem.js';

let host: HTMLDivElement;
let root: Root;
const onActivate = vi.fn();
const onClose = vi.fn();
const onDetach = vi.fn();

const render = async (props: { active: boolean; onDetach?: () => void }) => act(async () => root.render(
  <WorkspaceTabItem title="Notes" ariaLabel="Notes" icon={null} onActivate={onActivate} onClose={onClose} {...props} />,
));
const button = (name: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  host = document.createElement('div');
  root = createRoot(host);
});
afterEach(async () => act(async () => root.unmount()));

test('detach sits right before close, and only a tab that can detach has it', async () => {
  await render({ active: false, onDetach });
  const labels = Array.from(host.querySelectorAll('button[aria-label]'), (node) => node.getAttribute('aria-label'));
  expect(labels.indexOf('Detach Notes')).toBe(labels.indexOf('Close Notes') - 1);
  await render({ active: false });
  expect(button('Detach Notes')).toBeNull();
});

test('detach shows on hover or focus only, even on the active tab, while close stays visible there', async () => {
  await render({ active: true, onDetach });
  const detach = button('Detach Notes')!.className.split(' ');
  expect(detach).toContain('opacity-0');
  expect(detach).toContain('group-hover/tab:opacity-100');
  expect(detach).toContain('group-focus-within/tab:opacity-100');
  expect(detach).toContain('focus-visible:bg-accent');
  expect(detach).toContain('focus-visible:opacity-100');
  expect(detach).not.toContain('opacity-100');
  expect(detach).not.toContain('group-data-[active=true]/tab:opacity-100');
  expect(button('Close Notes')!.className.split(' ')).toContain('opacity-100');
});

test('detaching does not activate or close the tab', async () => {
  await render({ active: false, onDetach });
  await act(async () => button('Detach Notes')!.click());
  expect(onDetach).toHaveBeenCalledOnce();
  expect(onActivate).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
});
