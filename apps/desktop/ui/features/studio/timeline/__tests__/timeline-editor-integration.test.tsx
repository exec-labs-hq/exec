import { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEditor } from '@exec-studio/core/editor';
import type { CanvasWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';
import { ConsoleEntry } from '../../../../app/console/entry.js';
import { CanvasContextMenu } from '../../components/chrome/CanvasContextMenu.js';
import { CanvasToolbar } from '../../components/chrome/CanvasToolbar.js';
import { LayersPanel } from '../../components/panels/LayersPanel.js';
import type { StudioFileOperationStatus } from '../../model/file-operation.js';
import { UNSUPPORTED_VIDEO_FORMAT_MESSAGE } from '../../model/media-policy.js';
import type { StudioProjectView } from '../../model/project-view.js';
import { dispatchCanvasShortcut } from '../../runtime/canvas-shortcuts.js';
import { encodePlayerPopoutPayload } from '../../runtime/popout-payload.js';
import type { CanvasContextMenuEvent } from '@exec-studio/input';
import { useCanvasImport, type ImportRequest } from '../../runtime/useCanvasImport.js';
import { useEditorTimelineBridge } from '../../editor/runtime/useEditorTimelineBridge.js';
import { TIMELINE_ASSET_MIME } from '../model/layout.js';
import { clearTimelineDockMemory } from '../model/timeline-state.js';
import {
  SL08_AUD_HASH,
  SL08_PROJECT_A,
  SL08_VID_HASH,
  createSeededTimelineProject,
  mockRect,
} from './timeline-sl08-fixtures.js';

const ipc = vi.hoisted(() => ({
  edit: vi.fn(async () => ({ applied: 1, created: ['c_new'], changed: [], durationF: 180, warnings: [] })),
  importMedia: vi.fn(),
  queryOp: vi.fn(),
  listeners: new Map<string, (payload: unknown) => void>(),
}));

vi.mock('../../../../platform/tauri/studio/timeline.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../platform/tauri/studio/timeline.js')>()),
  studioTimelineEdit: ipc.edit,
}));

vi.mock('../../../../platform/tauri/studio/media.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../platform/tauri/studio/media.js')>()),
  studioMediaImport: ipc.importMedia,
}));

vi.mock('../../api/files.js', () => ({
  fileOperationResult: ipc.queryOp,
  cancelFileOperation: vi.fn(async () => ({})),
  exportPng: vi.fn(async () => ({})),
  exportFig: vi.fn(async () => ({})),
}));

vi.mock('../../../../platform/tauri/events.js', () => ({
  on: vi.fn(async (name: string, cb: (payload: unknown) => void) => {
    ipc.listeners.set(name, cb);
    return () => {
      if (ipc.listeners.get(name) === cb) ipc.listeners.delete(name);
    };
  }),
}));

vi.mock('../player-popout-public.js', () => ({
  PlayerPopoutWindow: ({ payload }: { payload: { projectId: string; view: string } }) => (
    <div data-testid="mock-player-popout-window" data-project-id={payload.projectId} data-view={payload.view} />
  ),
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLDivElement | undefined;
const origHref = window.location.href;

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  host?.remove();
  host = undefined;
  window.history.replaceState(null, '', origHref);
  ipc.listeners.clear();
  clearTimelineDockMemory();
  vi.clearAllMocks();
});

describe('The canvas has no timeline entry points; the editor bridge owns media import to the timeline', () => {
  it('leaves Shift+Enter and Shift+T to the canvas tools, while Undo stays shared', () => {
    const editor = createEditor();
    try {
      const view = { editor } as unknown as StudioProjectView;
      const props = { isFocused: () => true, tab: { id: 't1', draft: false, readOnly: false } } as never;
      const opts = {
        latest: { current: { props, view } },
        togglePanelRef: { current: () => {} },
        workspaceRef: { current: null },
        clipboardRef: { current: { pasteAt: async () => {}, copySelection: async () => {}, cutSelection: async () => {} } },
        importRef: { current: async () => {} },
        editable: () => true,
        setPresetsOpen: () => {},
        setShowRulers: () => {},
        setChromeHidden: () => {},
        fail: () => {},
      };
      const shiftEnter = new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, cancelable: true });
      dispatchCanvasShortcut(shiftEnter, opts);
      expect(shiftEnter.defaultPrevented).toBe(false);

      // Shift+T is not a canvas shortcut any more, and it does not become the T (text) tool either.
      dispatchCanvasShortcut(new KeyboardEvent('keydown', { key: 'T', shiftKey: true, cancelable: true }), opts);
      expect(editor.state.activeTool).not.toBe('TEXT');

      const undo = new KeyboardEvent('keydown', { key: 'z', metaKey: true, cancelable: true });
      dispatchCanvasShortcut(undo, opts);
      expect(undo.defaultPrevented).toBe(true);
    } finally {
      editor.dispose();
    }
  });

  it('offers no Add to timeline in the canvas toolbar or context menu, and layer drags carry no timeline asset', async () => {
    const project = createSeededTimelineProject(SL08_PROJECT_A);
    const editor = createEditor();
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    try {
      const pageId = editor.state.currentPageId;
      const mediaNode = editor.graph.createNode('RECTANGLE', pageId, { name: 'Hero Clip', x: 120, y: 0, width: 200, height: 120 });
      mediaNode.media = { kind: 'video', hash: SL08_VID_HASH, ext: 'mp4', width: 1920, height: 1080, durationMs: 4000 };
      editor.select([mediaNode.id]);
      const view = { editor, project, canEdit: true } as unknown as StudioProjectView;
      await act(async () => {
        root!.render(
          <div>
            <CanvasToolbar view={view} onImport={async () => {}} getCanEdit={() => true} />
            <CanvasContextMenu
              view={view}
              contextMenu={{ nativeEvent: { clientX: 40, clientY: 40 } as MouseEvent, documentPoint: { x: 40, y: 40 } } as unknown as CanvasContextMenuEvent}
              onDismissContextMenu={() => {}}
              onCopySelection={async () => {}}
              onPasteAt={async () => {}}
              onSettle={async () => {}}
              getCanEdit={() => true}
            />
            <LayersPanel editor={editor} getCanEdit={() => true} />
          </div>,
        );
      });
      expect(host.querySelector('button[aria-label="Add to timeline"]')).toBeNull();
      expect([...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].some((el) => el.textContent?.includes('Add to timeline'))).toBe(false);

      const layerRow = [...host.querySelectorAll<HTMLElement>('[role="treeitem"]')].find((el) => el.textContent?.includes('Hero Clip'))!;
      const types: string[] = [];
      const dragStart = Object.assign(new Event('dragstart', { bubbles: true, cancelable: true }), {
        dataTransfer: { setData: (t: string) => { types.push(t); }, effectAllowed: 'all' },
      });
      await act(async () => { layerRow.dispatchEvent(dragStart); });
      expect(types).not.toContain(TIMELINE_ASSET_MIME);
    } finally {
      editor.dispose();
      project.doc.destroy();
    }
  });

  it('places a dropped file on the timeline, refuses .webm without any edit, and routes ?standalone_player=', async () => {
    const project = createSeededTimelineProject(SL08_PROJECT_A);
    const editor = createEditor();
    const pane = createRef<HTMLElement>();
    let bridgeRef!: ReturnType<typeof useEditorTimelineBridge>;
    function Harness() {
      const tab = { id: 'tab_1', kind: 'canvas', surface: 'editor', projectId: SL08_PROJECT_A, threadId: 'th_1', slug: 'cut', title: 'Cut' } as CanvasWorkspaceTab;
      const view = { state: 'ready', clientId: 'c1', project, editor, canEdit: true } as unknown as StudioProjectView;
      const startImportRef = { current: async (_req?: ImportRequest) => {} };
      const bridge = useEditorTimelineBridge({ tab, view, pane, editable: () => true, startImport: (req) => startImportRef.current(req) });
      const imp = useCanvasImport(tab, view, () => ({ settle: async () => {}, getCanEdit: () => true, isCurrent: () => true }), bridge.importCallbacks);
      startImportRef.current = imp.importMedia;
      bridgeRef = bridge;
      return (
        <section ref={pane}>
          <div data-timeline-drop-zone="true" />
          <output data-testid="toast">{imp.importToast?.description ?? ''}</output>
        </section>
      );
    }

    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    try {
      await act(async () => root!.render(<Harness />));
      host.querySelector<HTMLElement>('[data-timeline-drop-zone="true"]')!.getBoundingClientRect = mockRect(0, 0, 800, 200);

      // The file result can arrive before the media registration's replica update.
      project.media.delete(SL08_AUD_HASH);
      const nodesBeforeImport = editor.graph.nodes.size;
      ipc.importMedia.mockResolvedValueOnce({ state: 'pending', operationToken: 'op-ok' });
      ipc.queryOp.mockResolvedValueOnce({ state: 'pending' });
      await act(async () => bridgeRef.onTimelineFileDrop('drop-ok', 220, 36));
      expect(ipc.importMedia).toHaveBeenCalledWith({
        project_id: SL08_PROJECT_A,
        client_id: 'c1',
        source: 'drop',
        drop_token: 'drop-ok',
        destination: 'timeline',
      });
      await act(async () => {
        ipc.listeners.get('studio://file-operation')!({
          projectId: SL08_PROJECT_A,
          operationToken: 'op-ok',
          kind: 'import',
          status: {
            state: 'completed',
            result: {
              kind: 'import',
              hashes: [SL08_AUD_HASH],
              nodeIds: [],
              assets: [{ hash: SL08_AUD_HASH, ext: 'mp3', kind: 'audio', durationMs: 4500 }],
            },
          } satisfies StudioFileOperationStatus,
        });
      });
      expect(ipc.edit).toHaveBeenCalledTimes(1);
      expect(ipc.edit).toHaveBeenCalledWith(expect.objectContaining({
        ops: expect.arrayContaining([expect.objectContaining({
          clip: expect.objectContaining({
            src: { hash: SL08_AUD_HASH, ext: 'mp3', durationMs: 4500 },
          }),
        })]),
      }));
      expect(editor.graph.nodes.size).toBe(nodesBeforeImport);

      // Unsupported .webm drop -> exact error message, zero additional timeline edits
      ipc.importMedia.mockResolvedValueOnce({ state: 'pending', operationToken: 'op-webm' });
      ipc.queryOp.mockResolvedValueOnce({ state: 'pending' });
      await act(async () => bridgeRef.onTimelineFileDrop('drop-webm', 220, 36));
      await act(async () => {
        ipc.listeners.get('studio://file-operation')!({
          projectId: SL08_PROJECT_A,
          operationToken: 'op-webm',
          kind: 'import',
          status: { state: 'failed', error: { code: 'unsupported_video_format', message: 'bad.webm', retryable: false } } satisfies StudioFileOperationStatus,
        });
      });
      expect(host.querySelector('[data-testid="toast"]')!.textContent).toBe(UNSUPPORTED_VIDEO_FORMAT_MESSAGE);
      expect(ipc.edit).toHaveBeenCalledTimes(1);

      // ConsoleEntry ?standalone_player= routing
      const raw = encodePlayerPopoutPayload({ projectId: SL08_PROJECT_A, view: 'player', accountKey: 'u1', threadId: 'th_1', slug: 'cut', title: 'Cut' });
      window.history.replaceState(null, '', `/?standalone_player=${encodeURIComponent(raw)}`);
      await act(async () => root!.render(<ConsoleEntry />));
      expect(host.querySelector('[data-testid="mock-player-popout-window"]')?.getAttribute('data-project-id')).toBe(SL08_PROJECT_A);
    } finally {
      editor.dispose();
      project.doc.destroy();
    }
  });
});
