import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { SystemStatusBanners, type SystemStatusBannersProps } from '../SystemStatusBanners.js';
let host: HTMLDivElement;
let root: Root;
const retry = vi.fn().mockResolvedValue(undefined);
beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.clearAllMocks(); });
const health = (service: 'core' | 'audio', state: 'healthy' | 'unavailable') => ({ service, state, message: 'internal implementation detail', retryable: true });
async function render(props: Partial<SystemStatusBannersProps> = {}) {
  await act(async () => root.render(<SystemStatusBanners storageHealth="healthy" audioHealth={undefined}
    coreHealth={undefined} onRetryAudio={retry} {...props} />));
}

test('boot and healthy state stay silent', async () => {
  await render(); expect(host.textContent).toBe('');
  await render({ audioHealth: health('audio', 'healthy'), coreHealth: health('core', 'healthy') });
  expect(host.querySelector('[role="alert"]')).toBeNull();
});
test('storage trouble remains visible without offering a fake dismissal or recovery', async () => {
  await render({ storageHealth: 'stalled' });
  expect(host.textContent).toContain('Saving is taking longer than usual.');
  expect(host.querySelector('[data-error-notice]')?.classList.contains('bg-card')).toBe(true);
  expect(host.querySelector('button')).toBeNull();
});
test('audio recovery is scoped, opaque, and does not expose internal health copy', async () => {
  await render({ audioHealth: health('audio', 'unavailable'), coreHealth: health('core', 'healthy') });
  expect(host.textContent).toContain('Voice is unavailable.');
  expect(host.textContent).not.toContain('internal implementation detail');
  await act(async () => host.querySelector<HTMLButtonElement>('button')!.click());
  expect(retry).toHaveBeenCalledOnce();
  await render({ audioHealth: health('audio', 'unavailable'), coreHealth: health('core', 'unavailable') });
  expect(host.querySelector('[role="alert"]')).toBeNull();
});
