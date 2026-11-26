import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Clip, Fps, Timeline, Track } from 'exec-video/model';
import { ClipInspector } from '../components/ClipInspector.js';
import { ProjectInspector } from '../components/ProjectInspector.js';
import { TimelineInspectorPanel } from '../components/TimelineInspectorPanel.js';
import { TrackInspector } from '../components/TrackInspector.js';
import type { TimelineAssetItem } from '../model/add-to-timeline.js';
import { clearTimelineDockMemory } from '../model/timeline-state.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PROJECT_ID = 'cp_11111111-1111-1111-1111-111111111111';
const HASH_A = 'a'.repeat(40);
const HASH_B = 'b'.repeat(40);
const HASH_AUD = 'c'.repeat(40);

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

const SAMPLE_ASSETS: readonly TimelineAssetItem[] = [
  { nodeId: 'node_v2', hash: HASH_B, ext: 'mp4', mediaKind: 'video', durationMs: 5000, name: 'B-roll Street' },
  { nodeId: 'node_img', hash: HASH_A, ext: 'png', mediaKind: 'image', name: 'Hero Still' },
  { nodeId: 'node_aud2', hash: HASH_AUD, ext: 'mp3', mediaKind: 'audio', durationMs: 9000, name: 'Alt Voice' },
];

it('returns to clip properties when the timeline selection changes while browsing project settings', async () => {
  const track: Track = { id: 'music', kind: 'music', name: 'Music bed', order: 0, muted: false, locked: false, gainDb: 0 };
  const clip: Clip = {
    id: 'intro', name: 'Intro cue', track: track.id, start: 45, dur: 60, type: 'media', mediaKind: 'audio',
    src: { hash: HASH_AUD, ext: 'mp3', durationMs: 3000 }, inMs: 0, speed: 1, gain: 1,
    fadeInF: 0, fadeOutF: 0, fit: 'cover', muteSource: false,
  };
  const nextClip = { ...clip, id: 'outro', name: 'Outro cue', start: 180 };
  const timeline: Timeline = { settings: { width: 1920, height: 1080, fps: 30 }, tracks: [track], clips: [clip, nextClip] };
  const show = (clipId: string) => renderNode(
    <TimelineInspectorPanel projectId={PROJECT_ID} timeline={timeline} selection={new Set([clipId])} selectedTrackId={null}
      assets={[]} ripple={false} onDispatchOps={() => {}} onSelectClip={() => {}} />,
  );

  await show(clip.id);
  const projectTab = [...container!.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((tab) => tab.textContent === 'Project')!;
  await act(async () => projectTab.click());
  expect(projectTab.getAttribute('aria-selected')).toBe('true');

  await show(nextClip.id);
  const clipTab = container!.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')!;
  expect(clipTab.textContent).toBe('Clip');
  expect(container!.querySelector('h2')?.textContent).toBe('Outro cue');
  expect(container!.textContent).toContain('00:06:00');
  expect(container!.textContent).toContain('Music bed');

  await act(async () => {
    clipTab.focus();
    clipTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  });
  const layersTab = container!.querySelector('[role="tab"][aria-selected="true"]')!;
  expect(layersTab.textContent).toBe('Layers');
  expect(document.activeElement).toBe(layersTab);
  expect(container!.querySelector('[role="tabpanel"]')?.getAttribute('aria-labelledby')).toBe(layersTab.id);
});

describe('SL08 ClipInspector, TransitionMenu, TrackInspector, and ProjectInspector', () => {
  it('emits exact video, image stillMotion, transition, replace_source, and reveal-on-canvas ops from ClipInspector', async () => {
    const onDispatchOps = vi.fn();
    const onRevealNode = vi.fn();
    const track: Track = { id: 'v1', kind: 'video', name: 'Video 1', order: 0, muted: false, locked: false, gainDb: 0 };
    const prevClip: Clip = {
      id: 'c1', track: 'v1', start: 0, dur: 90, type: 'media', mediaKind: 'video',
      src: { hash: HASH_A, ext: 'mp4', durationMs: 4000, node: 'node_v1' },
      inMs: 0, speed: 1, gain: 1, fadeInF: 0, fadeOutF: 0, fit: 'cover', muteSource: false,
    };
    const videoClip: Clip = {
      id: 'c2', track: 'v1', start: 90, dur: 90, type: 'media', mediaKind: 'video',
      src: { hash: HASH_A, ext: 'mp4', durationMs: 4000, hasAudio: true, node: 'node_v1' },
      inMs: 0, speed: 1, gain: 1, fadeInF: 0, fadeOutF: 0, fit: 'cover', muteSource: false,
    };
    const timeline: Timeline = { settings: { width: 1920, height: 1080, fps: 30 }, tracks: [track], clips: [prevClip, videoClip] };

    await renderNode(
      <ClipInspector
        projectId={PROJECT_ID}
        clip={videoClip}
        track={track}
        timeline={timeline}
        assets={SAMPLE_ASSETS}
        ripple={false}
        onDispatchOps={onDispatchOps}
        onRevealNode={onRevealNode}
      />,
    );

    // Speed 1.5x
    const speedSel = container!.querySelector<HTMLSelectElement>('select[aria-label="Clip speed"]')!;
    await act(async () => {
      speedSel.value = '1.5';
      speedSel.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(onDispatchOps).toHaveBeenLastCalledWith([{ op: 'set', id: 'c2', patch: { speed: 1.5 } }]);

    // Fit contain
    await act(async () => container!.querySelector<HTMLButtonElement>('button[aria-label="Fit contain"]')!.click());
    expect(onDispatchOps).toHaveBeenLastCalledWith([{ op: 'set', id: 'c2', patch: { fit: 'contain' } }]);

    // Mute source
    await act(async () => container!.querySelector<HTMLButtonElement>('button[aria-label="Mute clip audio"]')!.click());
    expect(onDispatchOps).toHaveBeenLastCalledWith([{ op: 'set', id: 'c2', patch: { muteSource: true } }]);

    // Fade in & fade out
    const fadeIn = container!.querySelector<HTMLInputElement>('input[aria-label="Fade in frames"]')!;
    await act(async () => {
      fadeIn.value = '10';
      fadeIn.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(onDispatchOps).toHaveBeenLastCalledWith([{ op: 'set', id: 'c2', patch: { fadeInF: 10 } }]);

    // TransitionMenu: pick wipe-left with 15 frames
    const trFrames = container!.querySelector<HTMLInputElement>('input[aria-label="Transition frames"]')!;
    await act(async () => {
      trFrames.value = '15';
      trFrames.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const trKind = container!.querySelector<HTMLSelectElement>('select[aria-label="Transition kind"]')!;
    await act(async () => {
      trKind.value = 'wipe-left';
      trKind.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(onDispatchOps).toHaveBeenLastCalledWith([
      { op: 'move', id: 'c2', start: 75 },
      { op: 'set', id: 'c2', patch: { transition: { kind: 'wipe-left', frames: 15 } } },
    ]);

    // Replace source -> keepTrim: true
    const replaceBtn = container!.querySelector<HTMLButtonElement>('button[data-replace-node="node_v2"]')!;
    await act(async () => replaceBtn.click());
    expect(onDispatchOps).toHaveBeenLastCalledWith([
      { op: 'replace_source', id: 'c2', src: { node: 'node_v2' }, keepTrim: true },
    ]);

    // Reveal on canvas
    await act(async () => container!.querySelector<HTMLButtonElement>('button[aria-label="Reveal on canvas"]')!.click());
    expect(onRevealNode).toHaveBeenCalledWith('node_v1');

    // Image clip stillMotion -> zoom-in, pan-right
    const imageClip: Clip = {
      ...videoClip, id: 'c_img', mediaKind: 'image', stillMotion: 'none',
      src: { hash: HASH_A, ext: 'png', node: 'node_img' },
    };
    await renderNode(
      <ClipInspector
        projectId={PROJECT_ID}
        clip={imageClip}
        track={track}
        timeline={{ ...timeline, clips: [prevClip, imageClip] }}
        assets={SAMPLE_ASSETS}
        ripple={false}
        onDispatchOps={onDispatchOps}
        onRevealNode={onRevealNode}
      />,
    );
    const motionSel = container!.querySelector<HTMLSelectElement>('select[aria-label="Still motion"]')!;
    await act(async () => {
      motionSel.value = 'pan-right';
      motionSel.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(onDispatchOps).toHaveBeenLastCalledWith([{ op: 'set', id: 'c_img', patch: { stillMotion: 'pan-right' } }]);
  });

  it('emits exact audio ClipInspector and TrackInspector ops (including persisted duck toggle)', async () => {
    const onDispatchOps = vi.fn();
    const onRevealNode = vi.fn();
    const musicTrack: Track = { id: 'm1', kind: 'music', name: 'Music', order: 0, muted: false, locked: false, gainDb: -6 };
    const audioClip: Clip = {
      id: 'a1', track: 'm1', start: 0, dur: 180, type: 'media', mediaKind: 'audio',
      src: { hash: HASH_AUD, ext: 'mp3', durationMs: 6000, node: 'node_aud1' },
      inMs: 0, speed: 1, gain: 1, fadeInF: 0, fadeOutF: 0, fit: 'cover', muteSource: false,
    };
    const timeline: Timeline = { settings: { width: 1920, height: 1080, fps: 30 }, tracks: [musicTrack], clips: [audioClip] };

    await renderNode(
      <ClipInspector
        projectId={PROJECT_ID}
        clip={audioClip}
        track={musicTrack}
        timeline={timeline}
        assets={SAMPLE_ASSETS}
        ripple={false}
        onDispatchOps={onDispatchOps}
        onRevealNode={onRevealNode}
      />,
    );

    const gainInput = container!.querySelector<HTMLInputElement>('input[aria-label="Clip volume percent"]')!;
    await act(async () => {
      gainInput.value = '80';
      gainInput.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(onDispatchOps).toHaveBeenLastCalledWith([{ op: 'set', id: 'a1', patch: { gain: 0.8 } }]);

    const replaceAud = container!.querySelector<HTMLButtonElement>('button[data-replace-node="node_aud2"]')!;
    await act(async () => replaceAud.click());
    expect(onDispatchOps).toHaveBeenLastCalledWith([
      { op: 'replace_source', id: 'a1', src: { node: 'node_aud2' }, keepTrim: true },
    ]);

    // TrackInspector: gainDb, mute, lock, duck toggle
    onDispatchOps.mockClear();
    await renderNode(<TrackInspector track={musicTrack} onDispatchOps={onDispatchOps} />);

    await act(async () => container!.querySelector<HTMLButtonElement>('button[aria-label="Duck music under voice"]')!.click());
    expect(onDispatchOps).toHaveBeenLastCalledWith([{ op: 'track_set', id: 'm1', duck: true, duckDb: -12 }]);

    await act(async () => container!.querySelector<HTMLButtonElement>('button[aria-label="Mute track"]')!.click());
    expect(onDispatchOps).toHaveBeenLastCalledWith([{ op: 'track_set', id: 'm1', muted: true }]);

    await act(async () => container!.querySelector<HTMLButtonElement>('button[aria-label="Lock track"]')!.click());
    expect(onDispatchOps).toHaveBeenLastCalledWith([{ op: 'track_set', id: 'm1', locked: true }]);
  });

  it('emits size presets and requires a one-time confirmation before changing fps in ProjectInspector', async () => {
    const onDispatchOps = vi.fn();
    function Wrapper() {
      const [fps, setFps] = useState<Fps>(30);
      return (
        <ProjectInspector
          projectId={PROJECT_ID}
          settings={{ width: 1920, height: 1080, fps }}
          onDispatchOps={(ops) => {
            onDispatchOps(ops);
            const first = ops[0];
            if (first?.op === 'settings' && first.fps) setFps(first.fps);
          }}
        />
      );
    }

    await renderNode(<Wrapper />);

    // Preset 9:16 1080x1920
    await act(async () => container!.querySelector<HTMLButtonElement>('button[data-size-preset="1080x1920"]')!.click());
    expect(onDispatchOps).toHaveBeenLastCalledWith([{ op: 'settings', width: 1080, height: 1920 }]);

    // Preset 4:5 1080x1350
    await act(async () => container!.querySelector<HTMLButtonElement>('button[data-size-preset="1080x1350"]')!.click());
    expect(onDispatchOps).toHaveBeenLastCalledWith([{ op: 'settings', width: 1080, height: 1350 }]);

    // First fps change (30 -> 60) asks for confirmation BEFORE dispatching
    onDispatchOps.mockClear();
    await act(async () => container!.querySelector<HTMLButtonElement>('button[data-fps-option="60"]')!.click());
    expect(onDispatchOps).not.toHaveBeenCalled();
    expect(container!.textContent).toContain('Clip timing may be rounded.');

    await act(async () => container!.querySelector<HTMLButtonElement>('button[aria-label="Confirm frame rate change"]')!.click());
    expect(onDispatchOps).toHaveBeenCalledExactlyOnceWith([{ op: 'settings', fps: 60 }]);

    // Second fps change in the same project applies immediately (one-time confirmation)
    onDispatchOps.mockClear();
    await act(async () => container!.querySelector<HTMLButtonElement>('button[data-fps-option="24"]')!.click());
    expect(onDispatchOps).toHaveBeenCalledExactlyOnceWith([{ op: 'settings', fps: 24 }]);
  });
});
