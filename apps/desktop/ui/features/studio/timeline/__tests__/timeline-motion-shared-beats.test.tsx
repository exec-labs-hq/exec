import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { instantiate } from 'exec-video/blocks';
import type { MotionClip, Timeline, Track } from 'exec-video/model';
import { TimelineInspectorPanel } from '../components/TimelineInspectorPanel.js';
import { buildAskAgentMotionPrompt } from '../model/motion-prompt.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PROJECT_ID = 'cp_22222222-2222-2222-2222-222222222222';
const HASH_MOT = 'e'.repeat(40);

let root: Root | undefined;
let container: HTMLDivElement | undefined;

function renderNode(node: React.ReactNode): Promise<void> {
  if (!container) {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  }
  return act(async () => {
    root!.render(node);
  });
}

afterEach(async () => {
  vi.useRealTimers();
  await act(async () => root?.unmount());
  root = undefined;
  container?.remove();
  container = undefined;
  vi.clearAllMocks();
});

describe('Motion shared-source scope fan-out, beat navigator, and Ask agent prompt', () => {
  it('fans out shared-source edits only when All placements is selected, renders dynamic MotionBeatNavigator, and enriches Ask agent prompt', async () => {
    vi.useFakeTimers();
    const onDispatchOps = vi.fn();
    const onCompose = vi.fn();
    const onSeek = vi.fn();
    const inst = instantiate('title-kinetic', { text: 'Initial' }, { width: 1920, height: 1080 });
    const motionTrack: Track = { id: 'm1', kind: 'motion', name: 'Motion', order: 0, muted: false, locked: false, gainDb: 0 };
    const beats = [
      { id: 'b1', label: 'Hero Intro', startMs: 0, durationMs: 4000 },
      { id: 'b2', label: 'Product Demo', startMs: 4000, durationMs: 4000 },
      { id: 'b3', label: 'Closing CTA', startMs: 8000, durationMs: 4000 },
    ];
    const clipA: MotionClip = {
      id: 'mot_a', type: 'motion', track: 'm1', start: 0, dur: 117, inMs: 0, name: 'Scene Part A',
      blockId: null, source: { hash: HASH_MOT, ext: 'html', bytes: inst.html.length }, sourceGroupId: 'grp_shared', revision: 3,
      params: { ...inst.params, text: 'Part A' }, paramDefs: inst.paramDefs, assets: {}, scope: 'full', beats,
    };
    const clipB: MotionClip = {
      id: 'mot_b', type: 'motion', track: 'm1', start: 117, dur: 150, inMs: 3000, name: 'Scene Part B',
      blockId: null, source: { hash: HASH_MOT, ext: 'html', bytes: inst.html.length }, sourceGroupId: 'grp_shared', revision: 3,
      params: { ...inst.params, text: 'Part B' }, paramDefs: inst.paramDefs, assets: {}, scope: 'full', beats,
    };
    const baseTimeline: Timeline = { settings: { width: 1920, height: 1080, fps: 30 }, tracks: [motionTrack], clips: [clipA, clipB] };

    const renderWith = (clips: MotionClip[], currentFrame: number) =>
      renderNode(
        <TimelineInspectorPanel
          projectId={PROJECT_ID} timeline={{ ...baseTimeline, clips }} selection={new Set(['mot_b'])}
          selectedTrackId={null} assets={[]} ripple={false} currentFrame={currentFrame}
          onDispatchOps={onDispatchOps} onCompose={onCompose} onSeek={onSeek}
        />,
      );

    await renderWith([clipA, clipB], 160);

    const facts = container!.querySelector('[data-testid="motion-source-facts"]')!;
    expect(facts.textContent).toContain('Source in:');
    expect(facts.textContent).toContain('3.00s');
    expect(facts.textContent).toContain('2 placements');

    const singleRadio = container!.querySelector<HTMLButtonElement>('[data-scope="single"]')!;
    const allRadio = container!.querySelector<HTMLButtonElement>('[data-scope="all"]')!;
    expect(singleRadio.getAttribute('aria-checked')).toBe('true');
    expect(allRadio.getAttribute('aria-checked')).toBe('false');

    const setInputValue = (el: HTMLInputElement, val: string) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(el, val);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    };

    const textInput = container!.querySelector<HTMLInputElement>('[data-param-input="text"]')!;
    await act(async () => setInputValue(textInput, 'Only B'));
    await act(async () => vi.advanceTimersByTime(200));
    expect(onDispatchOps).toHaveBeenCalledExactlyOnceWith([
      { op: 'set', id: 'mot_b', patch: { params: { text: 'Only B' } } },
    ]);

    onDispatchOps.mockClear();
    await act(async () => allRadio.click());
    expect(allRadio.getAttribute('aria-checked')).toBe('true');
    await act(async () => setInputValue(textInput, 'Shared Copy'));
    await act(async () => vi.advanceTimersByTime(200));
    expect(onDispatchOps).toHaveBeenCalledExactlyOnceWith([
      { op: 'set', id: 'mot_a', patch: { params: { text: 'Shared Copy' } } },
      { op: 'set', id: 'mot_b', patch: { params: { text: 'Shared Copy' } } },
    ]);

    const beat1Btn = container!.querySelector<HTMLButtonElement>('[data-testid="motion-beat-b1"]')!;
    const beat2Btn = container!.querySelector<HTMLButtonElement>('[data-testid="motion-beat-b2"]')!;
    expect(beat1Btn.textContent).toContain('Hero Intro');
    expect(beat1Btn.textContent).toContain('Trimmed');
    expect(beat1Btn.getAttribute('aria-current')).toBeNull();
    expect(beat2Btn.textContent).toContain('Product Demo');
    expect(beat2Btn.getAttribute('aria-current')).toBe('time');
    expect(container!.querySelector('[data-testid="motion-beat-b3"]')).toBeNull();

    await act(async () => beat1Btn.click());
    expect(onSeek).toHaveBeenCalledWith(117);
    await act(async () => beat2Btn.click());
    expect(onSeek).toHaveBeenCalledWith(147);

    const trimmedB: MotionClip = { ...clipB, start: 60, dur: 90, inMs: 4000 };
    await renderWith([clipA, trimmedB], 75);
    expect(container!.querySelector('[data-testid="motion-beat-b1"]')).toBeNull();
    const movedBeat2 = container!.querySelector<HTMLButtonElement>('[data-testid="motion-beat-b2"]')!;
    expect(movedBeat2.textContent).toContain('00:02.0 - 00:05.0');
    expect(movedBeat2.textContent).toContain('Trimmed');
    expect(movedBeat2.getAttribute('aria-current')).toBe('time');

    const prompt = buildAskAgentMotionPrompt({ ...clipB, inMs: 3913 }, [clipA, clipB]);
    expect(prompt).toContain('mot_b');
    expect(prompt).toContain('revision 3');
    expect(prompt).toContain('source in 3.91s');
    expect(prompt).toContain('video_timeline_edit set params');
    expect(prompt).toContain('mot_a');
    expect(prompt).toContain('shared_scope');
    expect(prompt).toContain('Visual beats (3): Hero Intro, Product Demo, Closing CTA.');
  });
});
