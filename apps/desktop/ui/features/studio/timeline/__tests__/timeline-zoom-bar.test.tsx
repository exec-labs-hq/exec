import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import DockShell from '../components/DockShell.js';
import { COMPACT_DOCK_WIDTH, ZOOM_BAR_DOCK_WIDTH } from '../model/layout.js';
import { clearTimelineDockMemory, recallTimelineState } from '../model/timeline-state.js';
import { MAX_PX_PER_FRAME, MIN_PX_PER_FRAME, sliderToZoom, zoomToSlider } from '../model/zoom.js';
import { openTimelineOptions } from './timeline-options-helpers.js';
import { SL08_PROJECT_A, createSeededTimelineProject } from './timeline-sl08-fixtures.js';

vi.mock('../../../../platform/tauri/studio/media.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../platform/tauri/studio/media.js')>()),
  studioMediaLease: vi.fn(async () => ({ token: 'f'.repeat(64), expiresInMs: 60_000 })),
  studioMediaDeriveStatus: vi.fn(async () => ({})),
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLDivElement | undefined;
let rect: ReturnType<typeof vi.spyOn> | undefined;

afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove();
  root = host = undefined;
  rect?.mockRestore();
  clearTimelineDockMemory();
});

async function mountDock(width: number): Promise<HTMLElement> {
  rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
    { width, height: 400, left: 0, top: 0, right: width, bottom: 400, x: 0, y: 0, toJSON: () => ({}) },
  );
  const project = createSeededTimelineProject(SL08_PROJECT_A, 'Cut');
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(
    <DockShell projectId={SL08_PROJECT_A} clientId="c1" project={project} height={280} mode="dock" onHeightChange={() => {}} />,
  ));
  return host;
}

const bar = (el: ParentNode) => el.querySelector<HTMLElement>('[role="group"][aria-label="Timeline zoom"]');

describe('timeline zoom on the bar', () => {
  it('maps zoom to a log slider and back, clamped at both ends', () => {
    expect(zoomToSlider(MIN_PX_PER_FRAME)).toBe(0);
    expect(zoomToSlider(MAX_PX_PER_FRAME)).toBeCloseTo(1);
    expect(sliderToZoom(zoomToSlider(2))).toBeCloseTo(2);
    expect(sliderToZoom(-1)).toBe(MIN_PX_PER_FRAME);
    expect(sliderToZoom(2)).toBe(MAX_PX_PER_FRAME);
  });

  it('keeps out, slider, in and Fit on a wide bar, and leaves zoom out of the options menu', async () => {
    const el = await mountDock(ZOOM_BAR_DOCK_WIDTH + 40);
    const group = bar(el)!;
    for (const label of ['Zoom timeline out', 'Zoom timeline in', 'Fit timeline']) {
      expect(group.querySelector(`button[aria-label="${label}"]`), label).not.toBeNull();
    }
    const menu = await openTimelineOptions(el);
    expect(menu.querySelector('button[aria-label="Zoom timeline in"]')).toBeNull();
  });

  it('sets and remembers zoom from the slider, and Fit changes it', async () => {
    const el = await mountDock(ZOOM_BAR_DOCK_WIDTH + 40);
    const slider = el.querySelector<HTMLInputElement>('input[aria-label="Timeline zoom level"]')!;
    await act(async () => {
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setValue.call(slider, '100');
      slider.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(recallTimelineState(SL08_PROJECT_A)?.pxPerFrame).toBe(MAX_PX_PER_FRAME);
    await act(async () => el.querySelector<HTMLButtonElement>('button[aria-label="Fit timeline"]')!.click());
    expect(recallTimelineState(SL08_PROJECT_A)?.pxPerFrame).toBeLessThan(MAX_PX_PER_FRAME);
  });

  it.each([['a mid-width', ZOOM_BAR_DOCK_WIDTH - 1], ['a narrow', COMPACT_DOCK_WIDTH - 100]])('moves zoom into the options menu in %s dock', async (_name, width) => {
    const el = await mountDock(width);
    expect(bar(el)).toBeNull();
    const menu = await openTimelineOptions(el);
    expect(menu.querySelector('button[aria-label="Zoom timeline in"]')).not.toBeNull();
  });
});
