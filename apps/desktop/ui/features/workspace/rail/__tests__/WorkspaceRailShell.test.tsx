import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { WorkspaceRailShell } from '../WorkspaceRailShell.js';

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

test('resizes the right rail from the keyboard using its physical edge direction', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const resize = vi.fn();
  try {
    await act(async () => root.render(
      <WorkspaceRailShell width={260} onResizeWidth={resize} header={null}>Files</WorkspaceRailShell>,
    ));
    const separator = host.querySelector<HTMLElement>('[role="separator"]')!;
    separator.focus();
    expect(document.activeElement).toBe(separator);
    expect(separator.getAttribute('aria-valuenow')).toBe('260');
    await act(async () => {
      separator.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
      separator.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    expect(resize.mock.calls).toEqual([[268], [252]]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
