import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type { Track } from 'exec-video/model';
import { TrackHeader } from '../components/TrackHeader.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const track: Track = { id: 'v1', kind: 'video', name: 'Video 1', order: 0, muted: false, locked: false, gainDb: 0 };
let root: Root; let host: HTMLDivElement;
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
async function render(t: Track, handlers: { onToggleLock?: (t: Track) => void; onToggleMute?: (t: Track) => void } = {}) {
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<TrackHeader track={t} {...handlers} />));
}
const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);

it('shows the lane name and toggles lock and mute without opening the panel', async () => {
  const onToggleLock = vi.fn(); const onToggleMute = vi.fn();
  await render(track, { onToggleLock, onToggleMute });
  expect(host.textContent).toContain('Video 1');
  await act(async () => button('Lock Video 1')!.click());
  await act(async () => button('Mute Video 1')!.click());
  expect(onToggleLock).toHaveBeenCalledExactlyOnceWith(track);
  expect(onToggleMute).toHaveBeenCalledExactlyOnceWith(track);
  expect(document.querySelector('[role="menu"]')).toBeNull();
});

it('names the opposite action and marks the toggle pressed when the lane is locked and muted', async () => {
  await render({ ...track, locked: true, muted: true });
  expect(button('Unlock Video 1')!.getAttribute('aria-pressed')).toBe('true');
  expect(button('Unmute Video 1')!.getAttribute('aria-pressed')).toBe('true');
});
