import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const clerk = vi.hoisted(() => ({ user: null as { id: string } | null }));
vi.mock('@clerk/react', () => ({ useUser: () => ({ user: clerk.user }) }));

import { NativeSessionGate } from '../NativeSessionGate.js';

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  clerk.user = { id: 'user_a' };
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const render = (publishedUserId: string | null) => act(async () => {
  root.render(<NativeSessionGate publishedUserId={publishedUserId}><p>Console</p></NativeSessionGate>);
});

// Regression: the Console used to open before the engine knew the person, so every load failed as signed out.
test('holds the Console until the engine has this person', async () => {
  await render(null);
  expect(host.textContent).toBe('');
  await render('user_a');
  expect(host.textContent).toBe('Console');
});

test('holds the Console again when the engine still has a different account', async () => {
  await render('user_b');
  expect(host.textContent).toBe('');
});
