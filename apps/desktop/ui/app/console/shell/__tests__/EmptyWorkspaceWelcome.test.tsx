import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { EmptyWorkspaceWelcome } from '../EmptyWorkspaceWelcome.js';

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

test('shows workspace context and sends its action to the existing composer', async () => {
  const onCompose = vi.fn();
  await act(async () => root.render(<EmptyWorkspaceWelcome repositoryName="atlas" branch="main" onCompose={onCompose} bottomInset={220} />));
  expect(host.firstElementChild?.classList.contains('surface-stage')).toBe(true);
  expect(Number.parseFloat((host.firstElementChild as HTMLElement).style.paddingBottom)).toBeGreaterThan(220);
  expect(host.querySelector('h2')?.textContent).toBe('Your next idea starts here');
  expect(host.querySelector('[aria-label="Repository: atlas"]')).not.toBeNull();
  expect(host.querySelector('[aria-label="Branch: main"]')).not.toBeNull();
  const action = host.querySelector('button');
  expect(action?.textContent).toBe('Plan a project');
  await act(async () => action?.click());
  expect(onCompose).toHaveBeenCalledExactlyOnceWith('Help me plan a project. Ask what I want to build or accomplish, then suggest a practical approach and clear next steps.');
});

test('supports an empty workspace without repository context or an unavailable action', async () => {
  await act(async () => root.render(<EmptyWorkspaceWelcome />));
  expect(host.querySelector('h2')?.textContent).toBe('Your next idea starts here');
  expect(host.querySelector('button')).toBeNull();
  expect(host.textContent).not.toContain('·');
});
