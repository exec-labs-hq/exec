import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { UserMessageCopy } from '../../conversations/transcript/components/UserMessageCopy.js';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

test('a message copies its own text, and the button stays hidden until hover or focus', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<UserMessageCopy text="Plan my trip"><p>Plan my trip</p></UserMessageCopy>));
  const button = host.querySelector('button[aria-label="Copy message"]') as HTMLButtonElement;
  expect(button.className).toContain('opacity-0');
  expect(button.className).toContain('group-hover/user:opacity-100');
  expect(button.className).toContain('focus-visible:opacity-100');
  await act(async () => button.click());
  expect(writeText).toHaveBeenCalledWith('Plan my trip');
  expect(host.querySelector('button[aria-label="Copied"]')).not.toBeNull();
  await act(async () => root.unmount());
  host.remove();
});

test('an attachment-only message has nothing to copy, so no button', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<UserMessageCopy text=""><p>card</p></UserMessageCopy>));
  expect(host.querySelector('button')).toBeNull();
  await act(async () => root.unmount());
  host.remove();
});
