import { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { createEditor } from '@exec-studio/core/editor';
import { createProjectDoc } from '@exec-studio/sync';
import type { CanvasWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';
import type { StudioFileOperationStatus } from '../../model/file-operation.js';
import { UNSUPPORTED_VIDEO_FORMAT_MESSAGE } from '../../model/media-policy.js';
import type { StudioProjectView } from '../../model/project-view.js';
import { useEditorFileDrop } from '../../editor/runtime/useEditorFileDrop.js';
import { useCanvasImport } from '../../runtime/useCanvasImport.js';
import DockShell from '../components/DockShell.js';
import { buildAddNodesToTimelineOps } from '../model/add-to-timeline.js';
import { extractEditorNodeAsset, type TimelineAssetItem } from '../model/asset-items.js';
import { planTimelineDropInsert } from '../model/drop-insert.js';
import { HEADER_COLUMN_WIDTH, RULER_HEIGHT } from '../model/layout.js';
import { TIMELINE_ASSET_MIME } from '../model/layout.js';
import { clearTimelineDockMemory } from '../model/timeline-state.js';
import {
  SL08_AUD_HASH,
  SL08_IMG_HASH,
  SL08_PROJECT_A,
  SL08_VID_HASH,
  mockRect,
  seedProjectMedia,
} from './timeline-sl08-fixtures.js';

const ipc = vi.hoisted(() => ({
  edit: vi.fn(async (_args?: unknown) => ({ applied: 1, created: ['c_new'], changed: [], durationF: 180, warnings: [] })),
  importMedia: vi.fn(),
  queryOp: vi.fn(),
  lease: vi.fn(async () => ({ token: 'f'.repeat(64), expiresInMs: 60_000 })),
  deriveStatus: vi.fn(async () => ({})),
  listeners: new Map<string, (payload: unknown) => void>(),
}));

vi.mock('../../../../platform/tauri/studio/timeline.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../platform/tauri/studio/timeline.js')>()),
  studioTimelineEdit: ipc.edit,
}));

vi.mock('../../../../platform/tauri/studio/media.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../platform/tauri/studio/media.js')>()),
  studioMediaImport: ipc.importMedia,
  studioMediaLease: ipc.lease,
  studioMediaDeriveStatus: ipc.deriveStatus,
}));

vi.mock('../../api/files.js', () => ({
  fileOperationResult: ipc.queryOp,
  cancelFileOperation: vi.fn(async () => ({})),
}));

vi.mock('../../../../platform/tauri/events.js', () => ({
  on: vi.fn(async (name: string, cb: (payload: unknown) => void) => {
    ipc.listeners.set(name, cb);
    return () => {
      if (ipc.listeners.get(name) === cb) ipc.listeners.delete(name);
    };
  }),
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let container: HTMLDivElement | undefined;

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  container?.remove();
  container = undefined;
  ipc.listeners.clear();
  clearTimelineDockMemory();
  vi.clearAllMocks();
});

/** The selected media layers, in the order the ops builder sorts them, as the add-to-timeline ops. */
function opsForSelection(editor: ReturnType<typeof createEditor>, project: ReturnType<typeof createProjectDoc>, timeline: Parameters<typeof buildAddNodesToTimelineOps>[1]) {
  const items = [...editor.state.selectedIds]
    .map((id) => extractEditorNodeAsset(editor, project, id))
    .filter((item): item is TimelineAssetItem => item !== null);
  return buildAddNodesToTimelineOps(items, timeline);
}

describe('SL08 Adding media to timeline, tray/canvas drag-drop, and external file drop', () => {
  it('builds 1 atomic Add-to-timeline Op[] batch in canvas reading order (top-to-bottom, left-to-right) with 3s image default', () => {
    const project = createProjectDoc({ id: SL08_PROJECT_A, title: 'Reading order' });
    const editor = createEditor();
    try {
      seedProjectMedia(project);
      const pageId = editor.state.currentPageId;
      const bottomRightVid = editor.graph.createNode('RECTANGLE', pageId, { name: 'Shot 3', x: 500, y: 320, width: 200, height: 120 });
      bottomRightVid.media = { kind: 'video', hash: SL08_VID_HASH, ext: 'mp4', width: 1920, height: 1080, durationMs: 4000 };
      const topRightImg = editor.graph.createNode('RECTANGLE', pageId, { name: 'Shot 2', x: 420, y: 40, width: 200, height: 120 });
      topRightImg.fills = [{ type: 'IMAGE', visible: true, opacity: 1, color: { r: 0, g: 0, b: 0, a: 1 }, imageHash: SL08_IMG_HASH, imageScaleMode: 'FILL' }];
      const topLeftImg = editor.graph.createNode('RECTANGLE', pageId, { name: 'Shot 1', x: 60, y: 40, width: 200, height: 120 });
      topLeftImg.fills = [{ type: 'IMAGE', visible: true, opacity: 1, color: { r: 0, g: 0, b: 0, a: 1 }, imageHash: SL08_IMG_HASH, imageScaleMode: 'FILL' }];
      const bedAudio = editor.graph.createNode('RECTANGLE', pageId, { name: 'Music', x: 60, y: 500, width: 320, height: 96 });
      bedAudio.media = { kind: 'audio', hash: SL08_AUD_HASH, ext: 'mp3', width: 0, height: 0, durationMs: 6000 };
      const pendingAudio = editor.graph.createNode('RECTANGLE', pageId, { name: 'Pending Audio', x: 400, y: 500, width: 320, height: 96 });
      pendingAudio.media = { kind: 'audio', pending: true };
      expect(extractEditorNodeAsset(editor, project, pendingAudio.id)).toBeNull();

      editor.select([bottomRightVid.id, topRightImg.id, topLeftImg.id, bedAudio.id, pendingAudio.id]);
      const ops = opsForSelection(editor, project, { settings: { width: 1920, height: 1080, fps: 30 }, tracks: [], clips: [] });

      expect(ops.filter((op) => op.op === 'track_add')).toHaveLength(2);
      const places = ops.filter((op) => op.op === 'place');
      expect(places).toHaveLength(4);
      expect(places.slice(0, 3).map((p) => (p.op === 'place' && p.clip ? { start: p.start, dur: p.clip.dur, node: (p.clip.src as { node: string }).node } : null))).toEqual([
        { start: 0, dur: 90, node: topLeftImg.id },
        { start: 90, dur: 90, node: topRightImg.id },
        { start: 180, dur: 120, node: bottomRightVid.id },
      ]);
      expect(places[3]).toMatchObject({ op: 'place', start: 0, clip: { type: 'media', mediaKind: 'audio', dur: 180, src: { node: bedAudio.id } } });

      // Locked t_vid_2 / t_aud_3 after earlier track deletion must never collide with t_vid_2 / t_aud_3
      const nonColliding = opsForSelection(editor, project, {
        settings: { width: 1920, height: 1080, fps: 30 },
        tracks: [
          { id: 't_vid_2', kind: 'video', name: 'Video 2', order: 0, muted: false, locked: true, gainDb: 0 },
          { id: 't_aud_3', kind: 'music', name: 'Music 3', order: 1, muted: false, locked: true, gainDb: 0 },
        ],
        clips: [],
      });
      const createdIds = nonColliding.filter((op) => op.op === 'track_add').map((op) => (op.op === 'track_add' ? op.id : ''));
      expect(createdIds).toHaveLength(2);
      expect(createdIds).not.toContain('t_vid_2');
      expect(createdIds).not.toContain('t_aud_3');
    } finally {
      editor.dispose();
      project.doc.destroy();
    }
  });

  it('plans tray and canvas-node drops with insertion line and emits exact Op[] payloads', async () => {
    const project = createProjectDoc({ id: SL08_PROJECT_A, title: 'Tray drop' });
    project.doc.transact(() => {
      const tl = project.doc.getMap('timeline');
      tl.set('settings', new Y.Map<unknown>([['width', 1920], ['height', 1080], ['fps', 30]]));
      const order = new Y.Array<string>();
      order.insert(0, ['v1']);
      tl.set('trackOrder', order);
      const tracks = new Y.Map<Y.Map<unknown>>();
      tracks.set('v1', new Y.Map<unknown>([['kind', 'video'], ['name', 'Video 1'], ['muted', false], ['locked', false], ['gainDb', 0]]));
      tl.set('tracks', tracks);
      tl.set('clips', new Y.Map<Y.Map<unknown>>());
    });

    const plan = planTimelineDropInsert({
      timeline: { settings: { width: 1920, height: 1080, fps: 30 }, tracks: [{ id: 'v1', kind: 'video', name: 'Video 1', order: 0, muted: false, locked: false, gainDb: 0 }], clips: [] },
      items: [
        { nodeId: 'n_img', hash: SL08_IMG_HASH, ext: 'png', mediaKind: 'image', name: 'Still' },
        { nodeId: 'n_vid', hash: SL08_VID_HASH, ext: 'mp4', mediaKind: 'video', durationMs: 4000, name: 'Clip' },
      ],
      trackAreaX: 60, trackAreaY: RULER_HEIGHT + 8, pxPerFrame: 2, trackHeights: {}, snap: false, playheadFrame: 0,
      visibleRange: { startFrame: 0, endFrame: 400 },
    });
    expect(plan).not.toBeNull();
    expect(plan!.indicator).toMatchObject({ frame: 30, trackId: 'v1' });
    expect(plan!.ops).toEqual([
      { op: 'place', track: 'v1', start: 30, clip: { type: 'media', mediaKind: 'image', dur: 90, src: { node: 'n_img' } } },
      { op: 'place', track: 'v1', start: 120, clip: { type: 'media', mediaKind: 'video', dur: 120, src: { node: 'n_vid' } } },
    ]);

    const collisionDrop = planTimelineDropInsert({
      timeline: { settings: { width: 1920, height: 1080, fps: 30 }, tracks: [{ id: 't_video_2', kind: 'video', name: 'Video 2', order: 0, muted: false, locked: true, gainDb: 0 }], clips: [] },
      items: [{ nodeId: 'n_img', hash: SL08_IMG_HASH, ext: 'png', mediaKind: 'image', name: 'Still' }],
      trackAreaX: 0, trackAreaY: 18, pxPerFrame: 2, trackHeights: {}, snap: false, playheadFrame: 0,
      visibleRange: { startFrame: 0, endFrame: 400 },
    });
    expect(collisionDrop).not.toBeNull();
    const addedDropTrack = collisionDrop!.ops.find((op) => op.op === 'track_add');
    expect(addedDropTrack?.op === 'track_add' ? addedDropTrack.id : '').not.toBe('t_video_2');

    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    try {
      await act(async () => {
        root!.render(<DockShell projectId={SL08_PROJECT_A} clientId="client-1" project={project} height={240} onHeightChange={() => {}} />);
      });
      const trackList = container.querySelector<HTMLElement>('[data-testid="timeline-track-list"]')!;
      trackList.getBoundingClientRect = mockRect(0, 0, 800, 200);
      const payload = JSON.stringify({ items: [{ nodeId: 'n_img', hash: SL08_IMG_HASH, ext: 'png', mediaKind: 'image', name: 'Still' }] });
      const dt = { types: [TIMELINE_ASSET_MIME], getData: (t: string) => (t === TIMELINE_ASSET_MIME ? payload : ''), dropEffect: 'none' };

      await act(async () => {
        trackList.dispatchEvent(Object.assign(new Event('dragover', { bubbles: true, cancelable: true }), { clientX: HEADER_COLUMN_WIDTH + 80, clientY: RULER_HEIGHT + 12, dataTransfer: dt }));
      });
      expect(container.querySelector('[data-testid="timeline-drop-insertion-line"]')).not.toBeNull();

      await act(async () => {
        trackList.dispatchEvent(Object.assign(new Event('drop', { bubbles: true, cancelable: true }), { clientX: HEADER_COLUMN_WIDTH + 80, clientY: RULER_HEIGHT + 12, dataTransfer: dt }));
      });
      expect(container.querySelector('[data-testid="timeline-drop-insertion-line"]')).toBeNull();
      expect(ipc.edit).toHaveBeenCalledWith({
        project_id: SL08_PROJECT_A,
        client_id: 'client-1',
        ops: [{ op: 'place', track: 'v1', start: 40, clip: { type: 'media', mediaKind: 'image', dur: 90, src: { node: 'n_img' } } }],
      });
    } finally {
      project.doc.destroy();
    }
  });

  it('routes external file drop over timeline through SL03 studio_media_import, places on completion, and shows exact message on .webm/.mkv with zero clips added', async () => {
    const project = createProjectDoc({ id: SL08_PROJECT_A, title: 'External drop' });
    const editor = createEditor();
    const pane = createRef<HTMLElement>();
    const onTimelineFileDrop = vi.fn();

    function Harness() {
      const tab = { projectId: SL08_PROJECT_A } as CanvasWorkspaceTab;
      const view = { clientId: 'client-1', project, editor } as unknown as StudioProjectView;
      const imp = useCanvasImport(
        tab,
        view,
        () => ({ settle: async () => {}, getCanEdit: () => true, isCurrent: () => true }),
        {
          onImported: (res) => {
            if (res.nodeIds.length > 0) {
              void ipc.edit({ project_id: SL08_PROJECT_A, client_id: 'client-1', ops: [{ op: 'place', track: 'v1', start: 0, clip: { type: 'media', mediaKind: 'video', dur: 120, src: { node: res.nodeIds[0]! } } }] });
            }
          },
        },
      );
      useEditorFileDrop({
        pane,
        canEdit: () => true,
        onDrag: () => {},
        onDrop: (dropToken, x, y) => {
          onTimelineFileDrop(dropToken, x, y);
          void imp.importMedia({ source: 'drop', dropToken, at: { x: 0, y: 0 } }).catch(() => {});
        },
      });
      return (
        <section ref={pane}>
          <canvas data-testid="canvas-surface" />
          <div data-timeline-drop-zone="true" />
          <output data-testid="toast-copy">{imp.importToast?.description ?? ''}</output>
        </section>
      );
    }

    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    try {
      await act(async () => root!.render(<Harness />));
      pane.current!.getBoundingClientRect = mockRect(0, 0, 800, 600);
      container.querySelector<HTMLElement>('[data-timeline-drop-zone="true"]')!.getBoundingClientRect = mockRect(0, 360, 800, 240);

      ipc.importMedia.mockResolvedValueOnce({ state: 'pending', operationToken: 'op-webm' });
      ipc.queryOp.mockResolvedValueOnce({ state: 'pending' });
      await act(async () => ipc.listeners.get('studio://drop')!({ dropToken: 'tok-webm', x: 240, y: 420 }));
      expect(onTimelineFileDrop).toHaveBeenCalledWith('tok-webm', 240, 420);
      await act(async () => {
        ipc.listeners.get('studio://file-operation')!({
          projectId: SL08_PROJECT_A,
          operationToken: 'op-webm',
          kind: 'import',
          status: { state: 'failed', error: { code: 'unsupported_video_format', message: 'clip.webm', retryable: false, details: { code: 'unsupported_video_format', fileName: 'clip.webm' } } } satisfies StudioFileOperationStatus,
        });
      });
      expect(container.querySelector('[data-testid="toast-copy"]')!.textContent).toBe(UNSUPPORTED_VIDEO_FORMAT_MESSAGE);
      expect(container.querySelector('[data-testid="toast-copy"]')!.textContent).toBe("Exec can't read this video format. Convert it to MP4 or MOV and add it again.");
      expect(ipc.edit).not.toHaveBeenCalled();

      ipc.importMedia.mockResolvedValueOnce({ state: 'completed', result: { kind: 'import', hashes: [SL08_VID_HASH], nodeIds: ['node_mp4'] } });
      await act(async () => ipc.listeners.get('studio://drop')!({ dropToken: 'tok-mp4', x: 240, y: 420 }));
      expect(ipc.edit).toHaveBeenCalledTimes(1);
      expect(ipc.edit).toHaveBeenCalledWith(expect.objectContaining({ ops: [expect.objectContaining({ op: 'place', clip: expect.objectContaining({ src: { node: 'node_mp4' } }) })] }));
    } finally {
      editor.dispose();
      project.doc.destroy();
    }
  });
});
