import type { Tool } from '@exec-studio/core/editor';
import type { CanvasViewProps } from '../model/contracts.js';
import type { CanvasPanel } from '../model/chrome.js';
import type { StudioProjectView } from '../model/project-view.js';
import { runLayerShortcut } from './canvas-layer-commands.js';
import { dispatchProjectShortcut } from './project-shortcuts.js';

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
  const node = target && 'nodeType' in target ? (target as Node) : null;
  const doc = (node?.nodeType === 9 ? (node as Document) : node?.ownerDocument)
    ?? (typeof document !== 'undefined' ? document : null);
  if (!editor || !current.isFocused()
    || event.defaultPrevented || event.isComposing
    || doc?.querySelector('dialog[open], [aria-modal="true"]')
    || (target && 'closest' in target && (target as HTMLElement).closest('input,textarea,select,[role="textbox"],[contenteditable]:not([contenteditable="false"])'))) return;
  const command = event.metaKey || event.ctrlKey;
  if (event.altKey && !command && !event.shiftKey && (event.code === 'Digit1' || event.code === 'Digit2')) {
    event.preventDefault(); togglePanelRef.current(event.code === 'Digit1' ? 'left' : 'inspector');
    return;
  }
  const canEdit = editable();
  const key = event.key.toLowerCase();
  try {
    if (dispatchProjectShortcut(event, { editor, tab: current.tab, canEdit, publishNamed: workspaceRef.current?.publishNamed })) return;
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
    } else if (canEdit && command && key === 'k') {
      event.preventDefault(); setPresetsOpen(true);
    } else if (canEdit && command && !event.shiftKey && !event.altKey && ['c', 'x', 'v'].includes(key)) {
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
