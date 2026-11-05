import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { NotificationView } from '../../model/notification-types.js';
import { NotificationRow } from '../NotificationRow.js';

let root: Root;
let host: HTMLDivElement;
const onOpen = vi.fn();
const onDismiss = vi.fn();

const view = (patch: Partial<NotificationView> = {}): NotificationView => ({
  id: 'n1', title: 'Some work did not finish', headline: 'Open the chat.', sourceLabel: 'Tasks',
  tone: 'error', action: { label: 'Open chat', route: 'home' }, unread: true, resolved: false,
  needsAction: true, occurredAtMs: Date.now(), projectId: null, source: 'personal', ...patch,
});
const render = (props: Partial<Parameters<typeof NotificationRow>[0]> = {}) =>
  act(async () => root.render(<ul><NotificationRow view={view()} onOpen={onOpen} onDismiss={onDismiss} {...props} /></ul>));
const buttons = () => [...host.querySelectorAll('button')];

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

test('the action label is part of the one open control, never a nested button', async () => {
  await render();
  expect(buttons().map((button) => button.textContent)).toEqual([
    expect.stringContaining('Open chat'), 'Dismiss',
  ]);
  expect(host.querySelector('button button')).toBeNull();
  await act(async () => buttons()[0]!.click());
  expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: 'n1' }));
});

test('dismissing never opens the row', async () => {
  await render();
  await act(async () => buttons()[1]!.click());
  expect(onDismiss).toHaveBeenCalledWith('n1');
  expect(onOpen).not.toHaveBeenCalled();
});

test('a row with no action is inert and a dense row has no dismiss', async () => {
  await render({ view: view({ action: null }), dense: true });
  expect(buttons()).toHaveLength(1);
  expect(buttons()[0]!.disabled).toBe(true);
  expect(host.querySelector('li')!.className).not.toContain('interactive-surface');
});

test('a resolved row is muted by its text, not by fading its controls', async () => {
  await render({ view: view({ resolved: true, unread: false }) });
  expect(host.querySelector('li')!.className).not.toContain('opacity');
  expect(host.textContent).toContain('Resolved');
});

test('the source renders as a labelled token, not loose text', async () => {
  await render();
  expect(host.querySelector('[aria-label="Source: Tasks"]')).not.toBeNull();
});
