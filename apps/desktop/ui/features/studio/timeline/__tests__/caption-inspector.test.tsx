import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CaptionClip, Timeline, Track } from 'exec-video/model';
import { TimelineInspectorPanel } from '../components/TimelineInspectorPanel.js';
import { clearTimelineDockMemory } from '../model/timeline-state.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PROJECT_ID = 'cp_11111111-1111-1111-1111-111111111111';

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
  await act(async () => root?.unmount());
  root = undefined;
  container?.remove();
  container = undefined;
  clearTimelineDockMemory();
  vi.clearAllMocks();
});

describe('SL11 CaptionInspector style, position, scale, and word merge/split/delete', () => {
  it('renders CaptionInspector for a selected CaptionClip and dispatches style, position, scale, text, merge, split, and delete ops', async () => {
    const onDispatchOps = vi.fn();
    const captionTrack: Track = {
      id: 'cap_trk',
      kind: 'caption',
      name: 'Captions',
      order: 0,
      muted: false,
      locked: false,
      gainDb: 0,
    };
    const captionClip: CaptionClip = {
      id: 'cap_1',
      type: 'caption',
      track: 'cap_trk',
      start: 0,
      dur: 120,
      name: 'Captions',
      style: 'pop',
      position: 'bottom',
      scale: 1,
      colorToken: 'text-primary',
      words: [
        { ms: 0, dur: 400, text: 'Meet Exec' },
        { ms: 420, dur: 380, text: 'Canvas' },
        { ms: 850, dur: 450, text: 'today.' },
      ],
    };
    const timeline: Timeline = {
      settings: { width: 1920, height: 1080, fps: 30 },
      tracks: [captionTrack],
      clips: [captionClip],
    };

    await renderNode(
      <TimelineInspectorPanel
        projectId={PROJECT_ID}
        timeline={timeline}
        selection={new Set(['cap_1'])}
        selectedTrackId={null}
        assets={[]}
        ripple={false}
        onDispatchOps={onDispatchOps}
      />,
    );

    expect(container!.querySelector('[data-testid="caption-inspector"]')).not.toBeNull();

    // 1. Style -> karaoke
    const styleSel = container!.querySelector<HTMLSelectElement>('select[aria-label="Caption style"]')!;
    await act(async () => {
      styleSel.value = 'karaoke';
      styleSel.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(onDispatchOps).toHaveBeenLastCalledWith([
      { op: 'set', id: 'cap_1', patch: { style: 'karaoke' } },
    ]);

    // 2. Position -> top
    const posSel = container!.querySelector<HTMLSelectElement>('select[aria-label="Caption position"]')!;
    await act(async () => {
      posSel.value = 'top';
      posSel.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(onDispatchOps).toHaveBeenLastCalledWith([
      { op: 'set', id: 'cap_1', patch: { position: 'top' } },
    ]);

    // 3. Scale -> 1.25
    const scaleInput = container!.querySelector<HTMLInputElement>('input[aria-label="Caption scale"]')!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(scaleInput, '1.25');
      scaleInput.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(onDispatchOps).toHaveBeenLastCalledWith([
      { op: 'set', id: 'cap_1', patch: { scale: 1.25 } },
    ]);

    // 4. Edit word 2 text (preserving DOM input identity across Yjs roundtrip + external Undo)
    const word2Input = container!.querySelector<HTMLInputElement>('input[aria-label="Word 2 text"]')!;
    word2Input.focus();
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(word2Input, 'Studio');
      word2Input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(onDispatchOps).toHaveBeenLastCalledWith([
      {
        op: 'set',
        id: 'cap_1',
        patch: {
          words: [
            { ms: 0, dur: 400, text: 'Meet Exec' },
            { ms: 420, dur: 380, text: 'Studio' },
            { ms: 850, dur: 450, text: 'today.' },
          ],
        },
      },
    ]);
    expect(container!.querySelector('input[aria-label="Word 2 text"]')).toBe(word2Input);

    // 5. Split word 1 ('Meet Exec' -> 'Meet' + 'Exec')
    await act(async () => {
      container!.querySelector<HTMLButtonElement>('button[aria-label="Split word 1"]')!.click();
    });
    expect(onDispatchOps).toHaveBeenLastCalledWith([
      {
        op: 'set',
        id: 'cap_1',
        patch: {
          words: [
            { ms: 0, dur: 200, text: 'Meet' },
            { ms: 200, dur: 200, text: 'Exec' },
            { ms: 420, dur: 380, text: 'Canvas' },
            { ms: 850, dur: 450, text: 'today.' },
          ],
        },
      },
    ]);

    // 6. Merge word 2 with next ('Canvas' + 'today.' -> 'Canvas today.')
    await act(async () => {
      container!.querySelector<HTMLButtonElement>('button[aria-label="Merge word 2 with next"]')!.click();
    });
    expect(onDispatchOps).toHaveBeenLastCalledWith([
      {
        op: 'set',
        id: 'cap_1',
        patch: {
          words: [
            { ms: 0, dur: 400, text: 'Meet Exec' },
            { ms: 420, dur: 880, text: 'Canvas today.' },
          ],
        },
      },
    ]);

    // 7. Delete word 3 ('today.')
    await act(async () => {
      container!.querySelector<HTMLButtonElement>('button[aria-label="Delete word 3"]')!.click();
    });
    expect(onDispatchOps).toHaveBeenLastCalledWith([
      {
        op: 'set',
        id: 'cap_1',
        patch: {
          words: [
            { ms: 0, dur: 400, text: 'Meet Exec' },
            { ms: 420, dur: 380, text: 'Canvas' },
          ],
        },
      },
    ]);
  });
});
