import type { Tool } from '@exec-studio/core/editor';
import type { CanvasViewProps } from '../model/contracts.js';
import type { CanvasPanel } from '../model/chrome.js';
import type { StudioProjectView } from '../model/project-view.js';
import { runLayerShortcut } from './canvas-layer-commands.js';

export const TIMELINE_FOCUS_ROOT_SELECTOR = '[data-timeline-focus-root="true"]';

/**
 * Registered timeline-focus-only shortcut keys (`06-broll-timeline-ui.md` s4).
 * When focus resides inside `[data-timeline-focus-root="true"]`, Canvas tool/zoom/layer shortcuts
 * yield to `useTimelineKeys` while shared canvas Undo/Redo (`Cmd+Z`) and Save (`Cmd+S`) remain active.
 */
export const TIMELINE_SHORTCUT_KEYS = [
  'Space',
  'S',
  'Delete',
  'Backspace',
  'J',
  'K',
  'L',
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'ArrowDown',
  'Home',
  'End',
  '+',
  '=',
  '-',
  'Shift+Z',
  'Shift+T',
  'Shift+Enter',
  'Cmd+D',
  'R',
  'N',
] as const;

export function isTimelineFocusTarget(target: EventTarget | null): boolean {
  const check = (node: unknown): boolean =>
    node instanceof HTMLElement && node.closest(TIMELINE_FOCUS_ROOT_SELECTOR) !== null;
  if (check(target)) return true;
  const doc = target instanceof Node ? target.ownerDocument : typeof document !== 'undefined' ? document : null;
  return check(doc?.activeElement ?? null);
}

interface CanvasShortcutOptions {
  latest: { readonly current: { props: CanvasViewProps; view: StudioProjectView } };
  togglePanelRef: { readonly current: (panel: CanvasPanel) => void };
  workspaceRef: { readonly current: { publishNamed: (tabId: string) => Promise<unknown> } | null };
  clipboardRef: { readonly current: {
    pasteAt: () => Promise<void>;
    copySelection: () => Promise<void>;
    cutSelection: () => Promise<void>;
  } };
  importRef: { readonly current: () => Promise<void> };
  onAddSelectionToTimeline?: () => void;
  onToggleTimelineExpanded?: () => void;
  editable: () => boolean;
  setPresetsOpen: (open: boolean) => void;
  setShowRulers: (update: (value: boolean) => boolean) => void;
  setChromeHidden: (update: (value: boolean) => boolean) => void;
  fail: () => void;
}

const tools: Readonly<Record<string, Tool>> = {
  v: 'SELECT', h: 'HAND', f: 'FRAME', r: 'RECTANGLE', o: 'ELLIPSE',
  l: 'LINE', p: 'PEN', t: 'TEXT', d: 'DRAW', a: 'ARROW', e: 'ERASER',
};

/** Dispatches the existing Canvas shortcut branches using their current owners. */
export function dispatchCanvasShortcut(event: KeyboardEvent, options: CanvasShortcutOptions): void {
  const { latest, togglePanelRef, workspaceRef, clipboardRef, importRef, editable,
    setPresetsOpen, setShowRulers, setChromeHidden, fail } = options;
  const { props: current, view: snapshot } = latest.current;
  const editor = snapshot.editor;
  const target = event.target;
  if (!editor || !current.isFocused()
    || event.defaultPrevented || event.isComposing
    || (target && 'closest' in target && (target as HTMLElement).closest('input,textarea,select,[role="textbox"],[contenteditable]:not([contenteditable="false"])'))) return;
  const command = event.metaKey || event.ctrlKey;
  if (event.altKey && !command && !event.shiftKey && (event.code === 'Digit1' || event.code === 'Digit2')) {
    event.preventDefault(); togglePanelRef.current(event.code === 'Digit1' ? 'left' : 'inspector');
    return;
  }
  if (command && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 's' && current.tab.draft && !current.tab.readOnly) {
    event.preventDefault(); void workspaceRef.current?.publishNamed(current.tab.id);
    return;
  }
  const key = event.key.toLowerCase();
  const inTimeline = isTimelineFocusTarget(target);
  const canEdit = editable();
  try {
    if (canEdit && command && !event.altKey && key === 'z') {
      event.preventDefault();
      if (event.shiftKey) editor.undo.redo(); else editor.undo.undo();
      return;
    }
    if (inTimeline) return;
    if (canEdit && !command && event.shiftKey && !event.altKey && event.key === 'Enter' && options.onAddSelectionToTimeline) {
      event.preventDefault(); options.onAddSelectionToTimeline();
      return;
    }
    if (!command && event.shiftKey && !event.altKey && key === 't' && options.onToggleTimelineExpanded) {
      event.preventDefault(); options.onToggleTimelineExpanded();
      return;
    }
    if (canEdit && runLayerShortcut(event, editor)) return;
    const shortcutTool = !command && !event.shiftKey && !event.altKey ? tools[key] : undefined;
    if (key === 'escape' && !command && !event.altKey && !event.shiftKey
      && (editor.state.activeTool !== 'SELECT' || editor.state.selectedIds.size)) {
      event.preventDefault();
      editor.clearSelection();
      editor.setTool('SELECT');
    } else if (shortcutTool && (canEdit || shortcutTool === 'HAND' || shortcutTool === 'SELECT')) {
      event.preventDefault();
      editor.setTool(shortcutTool);
    } else if (command && key === '0') {
      event.preventDefault(); editor.zoomTo100();
    } else if (command && ['+', '=', '-'].includes(key)) {
      event.preventDefault(); editor.zoomToLevel(editor.state.zoom * (key === '-' ? 0.8 : 1.25));
    } else if (!command && event.shiftKey && event.code === 'Digit1') {
      event.preventDefault(); editor.zoomToFit();
    } else if (!command && event.shiftKey && event.code === 'Digit2') {
      event.preventDefault(); editor.zoomToSelection();
    } else if (canEdit && command && key === 'k') { // Design PRD section 10
      event.preventDefault(); setPresetsOpen(true);
    } else if (canEdit && command && !event.shiftKey && !event.altKey && ['c', 'x', 'v'].includes(key)) {
      // Cmd C/X/V (Design PRD section 10). Nothing selected leaves Copy/Cut to the platform and writes no pasteboard.
      const owner = clipboardRef.current;
      if (key === 'v') { event.preventDefault(); void owner.pasteAt().catch(() => undefined); }
      else if (editor.state.selectedIds.size > 0) {
        event.preventDefault();
        void (key === 'c' ? owner.copySelection() : owner.cutSelection()).catch(() => undefined);
      }
    } else if (!command && event.shiftKey && key === 'r') {
      event.preventDefault(); setShowRulers(value => !value);
    } else if (command && key === '.') {
      event.preventDefault(); setChromeHidden(value => !value);
    } else if (canEdit && !command && !event.shiftKey && !event.altKey && key === 'i') {
      event.preventDefault(); void importRef.current().catch(() => undefined);
    }
  } catch { fail(); }
}
