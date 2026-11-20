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
import { dispatchCanvasShortcut, TIMELINE_SHORTCUT_KEYS } from '../../runtime/canvas-shortcuts.js';
import { encodePlayerPopoutPayload } from '../../runtime/popout-payload.js';
import type { CanvasContextMenuEvent } from '@exec-studio/input';
import { useCanvasImport, type ImportRequest } from '../../runtime/useCanvasImport.js';
import { useCanvasTimelineBridge } from '../../runtime/useCanvasTimelineBridge.js';
import { TIMELINE_ASSET_MIME } from '../model/layout.js';
import { clearTimelineDockMemory, recallTimelineState } from '../model/timeline-state.js';
import { useTimelineDockState } from '../runtime/useTimelineDockState.js';
import {
  SL08_IMG_HASH,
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

describe('SL08 Canvas shortcuts, Toolbar/ContextMenu/LayersPanel wiring, Bridge, and ConsoleEntry player route', () => {
  it('registers Shift+Enter and Shift+T in canvas shortcuts without hijacking T tool', () => {
    expect(TIMELINE_SHORTCUT_KEYS).toContain('Shift+Enter');
    expect(TIMELINE_SHORTCUT_KEYS).toContain('Shift+T');

    const editor = createEditor();
    const onAddSelectionToTimeline = vi.fn();
    const onToggleTimelineExpanded = vi.fn();
    try {
      const view = { editor } as unknown as StudioProjectView;
      const props = { isFocused: () => true, tab: { id: 't1', draft: false, readOnly: false } } as never;
      const opts = {
        latest: { current: { props, view } },
        togglePanelRef: { current: () => {} },
        workspaceRef: { current: null },
        clipboardRef: { current: { pasteAt: async () => {}, copySelection: async () => {}, cutSelection: async () => {} } },
        importRef: { current: async () => {} },
        onAddSelectionToTimeline,
        onToggleTimelineExpanded,
        editable: () => true,
        setPresetsOpen: () => {},
        setShowRulers: () => {},
        setChromeHidden: () => {},
        fail: () => {},
      };

      const shiftEnter = new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, cancelable: true });
      dispatchCanvasShortcut(shiftEnter, opts);
      expect(shiftEnter.defaultPrevented).toBe(true);
      expect(onAddSelectionToTimeline).toHaveBeenCalledTimes(1);

      const shiftT = new KeyboardEvent('keydown', { key: 'T', shiftKey: true, cancelable: true });
      dispatchCanvasShortcut(shiftT, opts);
      expect(shiftT.defaultPrevented).toBe(true);
      expect(onToggleTimelineExpanded).toHaveBeenCalledTimes(1);
      expect(editor.state.activeTool).not.toBe('TEXT');
    } finally {
      editor.dispose();
    }
  });

  it('surfaces Add to timeline in CanvasToolbar and CanvasContextMenu only when selection has media/image, and sets TIMELINE_ASSET_MIME in LayersPanel drag', async () => {
    const project = createSeededTimelineProject(SL08_PROJECT_A);
    const editor = createEditor();
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    try {
      const pageId = editor.state.currentPageId;
      const plain = editor.graph.createNode('RECTANGLE', pageId, { name: 'Plain Box', x: 0, y: 0, width: 100, height: 100 });
      const mediaNode = editor.graph.createNode('RECTANGLE', pageId, { name: 'Hero Clip', x: 120, y: 0, width: 200, height: 120 });
      mediaNode.media = { kind: 'video', hash: SL08_VID_HASH, ext: 'mp4', width: 1920, height: 1080, durationMs: 4000 };

      const onAdd = vi.fn();
      const view = { editor, project, canEdit: true } as unknown as StudioProjectView;

      // 1. Plain node selected -> no Add to timeline button
      editor.select([plain.id]);
      await act(async () => {
        root!.render(<CanvasToolbar view={view} onImport={async () => {}} onAddSelectionToTimeline={onAdd} getCanEdit={() => true} />);
      });
      expect(host.querySelector('button[aria-label="Add to timeline"]')).toBeNull();

      // 2. Media node selected -> toolbar button + context menu item both appear and invoke onAdd
      await act(async () => editor.select([mediaNode.id]));
      await act(async () => {
        root!.render(
          <div>
            <CanvasToolbar view={view} onImport={async () => {}} onAddSelectionToTimeline={onAdd} getCanEdit={() => true} />
            <CanvasContextMenu
              view={view}
              contextMenu={{ nativeEvent: { clientX: 40, clientY: 40 } as MouseEvent, documentPoint: { x: 40, y: 40 } } as unknown as CanvasContextMenuEvent}
              onDismissContextMenu={() => {}}
              onCopySelection={async () => {}}
              onPasteAt={async () => {}}
              onSettle={async () => {}}
              onAddSelectionToTimeline={onAdd}
              getCanEdit={() => true}
            />
            <LayersPanel editor={editor} project={project} getCanEdit={() => true} />
          </div>,
        );
      });

      const toolbarBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Add to timeline"]');
      expect(toolbarBtn).not.toBeNull();
      await act(async () => toolbarBtn!.click());
      expect(onAdd).toHaveBeenCalledTimes(1);

      const menuRow = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) => el.textContent?.includes('Add to timeline'));
      expect(menuRow).toBeDefined();
      await act(async () => menuRow!.click());
      expect(onAdd).toHaveBeenCalledTimes(2);

      // 3. LayersPanel HTML5 drag sets TIMELINE_ASSET_MIME
      const layerRow = [...host.querySelectorAll<HTMLElement>('[role="treeitem"]')].find((el) => el.textContent?.includes('Hero Clip'))!;
      let transferred = '';
      const dragStart = Object.assign(new Event('dragstart', { bubbles: true, cancelable: true }), {
        dataTransfer: { setData: (t: string, v: string) => { if (t === TIMELINE_ASSET_MIME) transferred = v; }, effectAllowed: 'all' },
      });
      await act(async () => { layerRow.dispatchEvent(dragStart); });
      expect(JSON.parse(transferred)).toMatchObject({ items: [{ nodeId: mediaNode.id, hash: SL08_VID_HASH, mediaKind: 'video' }] });
    } finally {
      editor.dispose();
      project.doc.destroy();
    }
  });

  it('connects useCanvasTimelineBridge (addSelection, external drop success + .webm refusal, revealNode) and routes ?standalone_player=', async () => {
    const project = createSeededTimelineProject(SL08_PROJECT_A);
    const editor = createEditor();
    const zoomSpy = vi.spyOn(editor, 'zoomToSelection').mockImplementation(() => {});
    const pageId = editor.state.currentPageId;
    const imgNode = editor.graph.createNode('RECTANGLE', pageId, { name: 'Card', x: 10, y: 20, width: 100, height: 100 });
    imgNode.fills = [{ type: 'IMAGE', visible: true, opacity: 1, color: { r: 0, g: 0, b: 0, a: 1 }, imageHash: SL08_IMG_HASH, imageScaleMode: 'FILL' }];
    editor.select([imgNode.id]);

    const pane = createRef<HTMLElement>();
    let bridgeRef!: ReturnType<typeof useCanvasTimelineBridge>;
    function Harness() {
      const tab = { id: 'tab_1', kind: 'canvas', projectId: SL08_PROJECT_A, threadId: 'th_1', slug: 'cut', title: 'Cut' } as CanvasWorkspaceTab;
      const view = { state: 'ready', clientId: 'c1', project, editor, canEdit: true } as unknown as StudioProjectView;
      const dock = useTimelineDockState(SL08_PROJECT_A, project);
      const startImportRef = { current: async (_req?: ImportRequest) => {} };
      const bridge = useCanvasTimelineBridge({ tab, view, pane, editable: () => true, timelineDock: dock, startImport: (req) => startImportRef.current(req) });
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

      await act(async () => bridgeRef.addSelectionToTimeline());
      expect(recallTimelineState(SL08_PROJECT_A)?.open).toBe(true);
      expect(ipc.edit).toHaveBeenCalledTimes(1);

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

      // Reveal node collapses expanded -> dock and selects + zooms
      await act(async () => bridgeRef.toggleTimelineExpanded());
      expect(recallTimelineState(SL08_PROJECT_A)?.mode).toBe('expanded');
      await act(async () => bridgeRef.revealNode(imgNode.id));
      expect(recallTimelineState(SL08_PROJECT_A)?.mode).toBe('dock');
      expect(zoomSpy).toHaveBeenCalled();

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
