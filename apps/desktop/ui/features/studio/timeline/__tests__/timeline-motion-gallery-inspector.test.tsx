import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { projectDocFrom } from '@exec-studio/sync';
import { instantiate, listBlocks } from 'exec-video/blocks';
import type { MotionClip, Timeline, Track } from 'exec-video/model';
import { BlockGallery } from '../components/BlockGallery.js';
import { MotionInspector } from '../components/MotionInspector.js';
import { TimelineInspectorPanel } from '../components/TimelineInspectorPanel.js';
import { TransportBar } from '../components/TransportBar.js';
import type { TimelineAssetItem } from '../model/add-to-timeline.js';
import { extractProjectBrand } from '../model/motion-gallery.js';
import { chooseAddItem } from './timeline-options-helpers.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PROJECT_ID = 'cp_22222222-2222-2222-2222-222222222222';
const HASH_LOGO = 'd'.repeat(40);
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

function makeBrandedProject() {
  const project = projectDocFrom(new Y.Doc());
  project.doc.transact(() => {
    const accentVar = new Y.Map<unknown>();
    accentVar.set('id', 'var_accent');
    accentVar.set('name', 'accent');
    accentVar.set('type', 'COLOR');
    accentVar.set('value', { r: 0.133, g: 0.773, b: 0.369, a: 1 });
    project.variables.set('var_accent', accentVar);

    const fontVar = new Y.Map<unknown>();
    fontVar.set('id', 'var_font');
    fontVar.set('name', 'heading_font');
    fontVar.set('type', 'STRING');
    fontVar.set('value', 'Space Grotesk');
    project.variables.set('var_font', fontVar);
  });
  return project;
}

describe('SL13 TransportBar Motion button, BlockGallery, and MotionInspector', () => {
  it('offers Motion in the TransportBar Add panel and filters/searches/inserts every block in BlockGallery with brand tokens at playhead', async () => {
    const onToggleMotion = vi.fn();
    await renderNode(
      <TransportBar
        playing={false} frame={45} durationF={300} fps={30} mode="dock" compact={false} zoomOnBar pxPerFrame={2} clipCount={0} verifyFindings={[]}
        muted={false} snap ripple={false} motionOpen={false} inspectorOpen={false} canPopOutPlayer={false} playerPoppedOut={false}
        onToggleMotion={onToggleMotion} onTogglePlay={() => {}} onStepFrames={() => {}} onToggleMute={() => {}}
        onModeChange={() => {}} onZoomStep={() => {}} onZoomSet={() => {}} onZoomFit={() => {}}
      />,
    );

    await chooseAddItem(container!, 'Motion');
    expect(onToggleMotion).toHaveBeenCalledTimes(1);

    const project = makeBrandedProject();
    const brand = extractProjectBrand(project, null);
    expect(brand.fontFamily).toBe('Space Grotesk');
    expect(brand.colors?.accent).toBeTruthy();

    const onDispatchOps = vi.fn();
    const emptyTimeline: Timeline = {
      settings: { width: 1920, height: 1080, fps: 30 },
      tracks: [],
      clips: [],
    };

    await renderNode(
      <BlockGallery
        timeline={emptyTimeline}
        playheadFrame={45}
        brand={brand}
        onDispatchOps={onDispatchOps}
      />,
    );

    // Lists every block initially with static 320px preview thumbnails
    const visibleIds = () => [...container!.querySelectorAll('[data-block-id]')].map((el) => el.getAttribute('data-block-id'));
    expect(visibleIds()).toEqual(listBlocks().map((block) => block.id));
    const previewImgs = [...container!.querySelectorAll<HTMLImageElement>('[data-block-id] img')];
    expect(previewImgs).toHaveLength(listBlocks().filter((block) => !block.previewPending).length);
    expect(previewImgs[0]!.getAttribute('src')).toBe('/studio/video/blocks/title-kinetic/preview.png');

    // Pick a native category, then narrow those results with search.
    const category = container!.querySelector<HTMLSelectElement>('select[aria-label="Motion block category"]')!;
    await act(async () => {
      category.value = 'data';
      category.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(visibleIds()).toEqual(listBlocks({ family: 'data' }).map((block) => block.id));

    // Search query narrows to stat-countup
    const searchInput = container!.querySelector<HTMLInputElement>('input[aria-label="Search motion blocks"]')!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(searchInput, 'count');
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));
      searchInput.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(visibleIds()).toEqual(['stat-countup']);

    // Insert stat-countup at playhead frame 45 -> creates motion track + places clip with brand color
    const addBtn = container!.querySelector<HTMLButtonElement>('button[data-insert-block="stat-countup"]')!;
    await act(async () => addBtn.click());
    expect(onDispatchOps).toHaveBeenCalledTimes(1);
    const batch = onDispatchOps.mock.calls[0]![0];
    expect(batch).toHaveLength(2);
    expect(batch[0]).toMatchObject({ op: 'track_add', kind: 'motion' });
    expect(batch[1]).toMatchObject({
      op: 'place',
      start: 45,
      clip: expect.objectContaining({
        type: 'motion',
        blockId: 'stat-countup',
        dur: 90,
        params: expect.objectContaining({ color: brand.colors!.accent }),
      }),
    });
  });

  it('renders MotionInspector inside TimelineInspectorPanel, coalesces rapid 200ms edits into ONE set op, and seeds Ask agent composer context', async () => {
    vi.useFakeTimers();
    const project = makeBrandedProject();
    const onDispatchOps = vi.fn();
    const onCompose = vi.fn();

    const inst = instantiate('title-kinetic', { text: 'Hello' }, { width: 1920, height: 1080 });
    const motionTrack: Track = { id: 'm1', kind: 'motion', name: 'Motion', order: 0, muted: false, locked: false, gainDb: 0 };
    const motionClip: MotionClip = {
      id: 'mot_hero',
      type: 'motion',
      track: 'm1',
      start: 0,
      dur: 90,
      name: 'Opening Kinetic',
      blockId: 'title-kinetic',
      source: { hash: HASH_MOT, ext: 'html', bytes: inst.html.length },
      revision: 1,
      params: inst.params,
      paramDefs: [
        ...inst.paramDefs,
        { key: 'logo', type: 'image', label: 'Logo image', default: '' },
        { key: 'showBadge', type: 'bool', label: 'Show badge', default: false },
      ],
      assets: {},
      scope: 'full',
    };
    const timeline: Timeline = { settings: { width: 1920, height: 1080, fps: 30 }, tracks: [motionTrack], clips: [motionClip] };
    const assets: readonly TimelineAssetItem[] = [
      { nodeId: 'node_logo', hash: HASH_LOGO, ext: 'png', mediaKind: 'image', name: 'Exec Mark' },
    ];

    const renderInspector = (clips: MotionClip[]) =>
      renderNode(
        <TimelineInspectorPanel
          projectId={PROJECT_ID} project={project} timeline={{ ...timeline, clips }}
          selection={new Set(['mot_hero'])} selectedTrackId={null} assets={assets} ripple={false}
          onDispatchOps={onDispatchOps} onCompose={onCompose}
        />,
      );

    await renderInspector([motionClip]);

    // One row per paramDef, and strictly NO code editor or keyframe editor
    expect(container!.querySelectorAll('[data-motion-param-row]')).toHaveLength(motionClip.paramDefs.length);
    expect(container!.textContent?.toLowerCase()).not.toContain('keyframe');
    expect(container!.querySelector('code, pre')).toBeNull();

    // Rapid burst of edits across text + enum + image within < 200ms -> 0 calls until 200ms, then 1 coalesced set op
    const textInput = container!.querySelector<HTMLInputElement>('[data-param-input="text"]')!;
    const alignSelect = container!.querySelector<HTMLSelectElement>('[data-param-input="align"]')!;
    const logoSelect = container!.querySelector<HTMLSelectElement>('[data-param-input="logo"]')!;

    const setInputValue = (el: HTMLInputElement, val: string) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(el, val);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    };

    await act(async () => setInputValue(textInput, 'Ship'));
    await act(async () => {
      vi.advanceTimersByTime(80);
      setInputValue(textInput, 'Ship Faster');
    });
    await act(async () => {
      vi.advanceTimersByTime(80);
      alignSelect.value = 'left';
      alignSelect.dispatchEvent(new Event('change', { bubbles: true }));
      logoSelect.value = 'node_logo';
      logoSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });

    // Still inside 200ms from last edit -> zero dispatches yet!
    expect(onDispatchOps).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTime(200));

    // Exactly ONE undo step (`set` op) with all burst edits merged!
    expect(onDispatchOps).toHaveBeenCalledTimes(1);
    expect(onDispatchOps).toHaveBeenCalledWith([
      { op: 'set', id: 'mot_hero', patch: { params: { text: 'Ship Faster', align: 'left', logo: 'node_logo' } } },
    ]);

    // Host echoes flushed params, then Undo (Cmd+Z) and external agent motion_write update rendered inputs
    await renderInspector([
      { ...motionClip, params: { ...motionClip.params, text: 'Ship Faster', align: 'left', logo: 'node_logo' } },
    ]);
    await renderInspector([motionClip]);
    expect(container!.querySelector<HTMLInputElement>('[data-param-input="text"]')!.value).toBe('Hello');

    await renderInspector([
      { ...motionClip, revision: 2, params: { ...motionClip.params, text: 'Agent Headline' } },
    ]);
    expect(container!.querySelector<HTMLInputElement>('[data-param-input="text"]')!.value).toBe('Agent Headline');

    // "Ask agent to change this" seeds chat composer context with selected clip
    const askBtn = container!.querySelector<HTMLButtonElement>('button[aria-label="Ask agent to change this"]')!;
    await act(async () => askBtn.click());
    expect(onCompose).toHaveBeenCalledTimes(1);
    expect(onCompose.mock.calls[0]![0]).toContain('Opening Kinetic');
    expect(onCompose.mock.calls[0]![0]).toContain('mot_hero');
    expect(onCompose.mock.calls[0]![0]).toContain('title-kinetic');

    // Direct MotionInspector unmount while edit is pending flushes immediately without losing user work
    onDispatchOps.mockClear();
    await renderNode(<MotionInspector clip={motionClip} project={project} assets={assets} onDispatchOps={onDispatchOps} />);
    const textInput2 = container!.querySelector<HTMLInputElement>('[data-param-input="text"]')!;
    await act(async () => setInputValue(textInput2, 'Saved On Unmount'));
    expect(onDispatchOps).not.toHaveBeenCalled();
    await act(async () => root?.unmount());
    root = undefined;
    expect(onDispatchOps).toHaveBeenCalledExactlyOnceWith([
      { op: 'set', id: 'mot_hero', patch: { params: { text: 'Saved On Unmount' } } },
    ]);
  });

  it('preserves bound canvas FRAME refs in MotionParamField image select for ui-demo clips', async () => {
    const uiInst = instantiate('ui-demo', { frame: 'frame_checkout' }, { width: 1920, height: 1080 });
    const uiClip: MotionClip = {
      id: 'mot_uidemo',
      type: 'motion',
      track: 'm1',
      start: 0,
      dur: 150,
      name: 'Checkout UI Demo',
      blockId: 'ui-demo',
      source: { hash: HASH_MOT, ext: 'html', bytes: uiInst.html.length },
      revision: 1,
      params: uiInst.params,
      paramDefs: uiInst.paramDefs,
      assets: {},
      scope: 'full',
    };
    const assets: readonly TimelineAssetItem[] = [
      { nodeId: 'node_logo', hash: HASH_LOGO, ext: 'png', mediaKind: 'image', name: 'Exec Mark' },
    ];
    await renderNode(<MotionInspector clip={uiClip} assets={assets} onDispatchOps={() => {}} />);
    const frameSelect = container!.querySelector<HTMLSelectElement>('[data-param-input="frame"]')!;
    expect(frameSelect.value).toBe('frame_checkout');
  });
});
