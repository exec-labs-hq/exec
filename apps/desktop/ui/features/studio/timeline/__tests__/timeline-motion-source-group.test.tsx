import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { instantiate } from 'exec-video/blocks';
import type { MotionClip, Timeline, Track } from 'exec-video/model';
import { TimelineInspectorPanel } from '../components/TimelineInspectorPanel.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let container: HTMLDivElement | undefined;
afterEach(async () => {
  vi.useRealTimers();
  await act(async () => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
});

const inst = instantiate('title-kinetic', { text: 'Initial' }, { width: 1920, height: 1080 });
const track = (id: string, locked: boolean, order: number): Track => ({ id, kind: 'motion', name: id, order, muted: false, locked, gainDb: 0 });
const clip = (id: string, trackId: string, sourceGroupId?: string, sourcePath?: string): MotionClip => ({
  id, type: 'motion', track: trackId, start: 0, dur: 60, inMs: 0, name: id, blockId: null,
  source: { hash: 'e'.repeat(40), ext: 'html', bytes: inst.html.length }, revision: 1,
  params: { ...inst.params }, paramDefs: inst.paramDefs, assets: {}, scope: 'full',
  ...(sourceGroupId ? { sourceGroupId } : {}),
  ...(sourcePath ? { sourcePath } : {}),
});

it('shares edits by source group and skips placements on locked tracks', async () => {
  vi.useFakeTimers();
  const onDispatchOps = vi.fn();
  const clips = [
    clip('a', 't1', 'g1'), clip('b', 't2', 'g1'), clip('locked', 't3', 'g1'), clip('other', 't1', 'g2'),
  ];
  const timeline: Timeline = {
    settings: { width: 1920, height: 1080, fps: 30 },
    tracks: [track('t1', false, 0), track('t2', false, 1), track('t3', true, 2)], clips,
  };
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(
    <TimelineInspectorPanel projectId="cp_22222222-2222-2222-2222-222222222222" timeline={timeline}
      selection={new Set(['a'])} selectedTrackId={null} assets={[]} ripple={false} onDispatchOps={onDispatchOps} />,
  ));
  const facts = container.querySelector('[data-testid="motion-source-facts"]')!;
  expect(facts.textContent).toContain('2 placements (1 locked, not edited)');
  await act(async () => container!.querySelector<HTMLButtonElement>('[data-scope="all"]')!.click());
  const input = container.querySelector<HTMLInputElement>('[data-param-input="text"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Shared');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    vi.advanceTimersByTime(200);
  });
  expect(onDispatchOps).toHaveBeenCalledExactlyOnceWith([
    { op: 'set', id: 'a', patch: { params: { text: 'Shared' } } },
    { op: 'set', id: 'b', patch: { params: { text: 'Shared' } } },
  ]);
});

it('groups legacy clips by source path and never groups clips with neither', async () => {
  const clips = [clip('a', 't1', undefined, 'x.html'), clip('b', 't2', undefined, 'x.html'), clip('c', 't1', undefined, 'y.html'), clip('d', 't2')];
  const timeline: Timeline = { settings: { width: 1920, height: 1080, fps: 30 }, tracks: [track('t1', false, 0), track('t2', false, 1)], clips };
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  const show = (id: string) => act(async () => root!.render(
    <TimelineInspectorPanel projectId="cp_22222222-2222-2222-2222-222222222222" timeline={timeline}
      selection={new Set([id])} selectedTrackId={null} assets={[]} ripple={false} onDispatchOps={vi.fn()} />,
  ));
  await show('a');
  expect(container.querySelector('[data-testid="motion-source-facts"]')!.textContent).toContain('2 placements');
  await show('d');
  expect(container.querySelector('[data-testid="motion-source-facts"]')).toBeNull();
});
