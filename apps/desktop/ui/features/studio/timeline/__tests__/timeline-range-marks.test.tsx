import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Clip, Timeline } from 'exec-video/model';
import { onToastDispatchedForTest } from '../../../../components/toast.js';
import { clearTimelineDockMemory } from '../model/timeline-state.js';
import { useClipRange } from '../runtime/useClipRange.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const clip: Clip = {
  id: 'c1', type: 'media', track: 'v1', start: 60, dur: 90, mediaKind: 'video',
  src: { hash: 'a'.repeat(40), ext: 'mp4', durationMs: 15_000, w: 1920, h: 1080 },
  inMs: 0, speed: 1, gain: 1, fadeInF: 0, fadeOutF: 0, fit: 'cover', muteSource: false,
};
const timeline: Timeline = {
  settings: { width: 1920, height: 1080, fps: 30 },
  tracks: [{ id: 'v1', kind: 'video', name: 'v1', order: 0, muted: false, locked: false, gainDb: 0 }],
  clips: [clip],
};

let api: ReturnType<typeof useClipRange>;
let root: Root;
let host: HTMLDivElement;
const scroller = { current: null };
const dispatchOps = vi.fn(async () => null);

function Probe() {
  api = useClipRange({ projectId: 'cp_1', available: true, timeline, selectedClipId: 'c1', pxPerFrame: 2, scroller, dispatchOps });
  return null;
}
const mark = (frame: number, edge: 'start' | 'end') => act(async () => api.mark('c1', frame, edge));
const toasts: string[] = [];
let stop = () => {};

beforeEach(async () => {
  clearTimelineDockMemory();
  toasts.length = 0;
  stop = onToastDispatchedForTest((toast) => { toasts.push(toast.body); });
  host = document.createElement('div');
  root = createRoot(host);
  await act(async () => root.render(<Probe />));
  await act(async () => api.toggle());
});
afterEach(async () => {
  stop();
  await act(async () => root.unmount());
  dispatchOps.mockClear();
});

describe('I and O marking', () => {
  it('ignores I before the clip and O after it, and no deletable range appears', async () => {
    await mark(0, 'start');
    await mark(400, 'end');
    expect(api.range).toBeNull();
    expect(api.ready).toBe(false);
    await act(async () => api.apply('remove'));
    expect(dispatchOps).not.toHaveBeenCalled();
    expect(toasts.filter((m) => m.includes('playhead onto the selected clip'))).toHaveLength(2);
  });

  it('keeps an existing selection intact when a later marker is outside the clip', async () => {
    await mark(90, 'start');
    await mark(120, 'end');
    expect(api.range).toEqual({ clipId: 'c1', start: 90, end: 120 });
    await mark(0, 'start');
    await mark(400, 'end');
    expect(api.range).toEqual({ clipId: 'c1', start: 90, end: 120 });
  });

  it('accepts exact boundaries, so an intentional full-clip range still works', async () => {
    await mark(60, 'start');
    await mark(150, 'end');
    expect(api.range).toEqual({ clipId: 'c1', start: 60, end: 150 });
    expect(api.ready).toBe(true);
    expect(api.canSplit).toBe(false);
    expect(toasts).toHaveLength(0);
  });
});
