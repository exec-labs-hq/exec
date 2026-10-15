import type { Editor } from '@exec-studio/core/editor';

type LayerFlag = 'locked' | 'visible';

const FLAG_LABELS: Readonly<Record<LayerFlag, string>> = { locked: 'Toggle lock', visible: 'Toggle visibility' };

/** Whether every selected layer is locked (`locked`) or hidden (`visible`), so the next toggle clears the flag. */
export function selectionFlagIsSet(editor: Editor, flag: LayerFlag): boolean {
  const nodes = [...editor.state.selectedIds].flatMap((id) => editor.graph.getNode(id) ?? []);
  return nodes.length > 0 && nodes.every((node) => (flag === 'locked' ? node.locked : node.visible === false));
}

/**
 * Locks or hides the whole selection, or restores it when every layer already has the flag. A mixed selection
 * is brought to one state instead of flipping each layer, and the change is a single undo step.
 */
export function toggleSelectionFlag(editor: Editor, flag: LayerFlag): void {
  const clear = selectionFlagIsSet(editor, flag);
  const changes = flag === 'locked' ? { locked: !clear } : { visible: clear };
  editor.undo.runBatch(FLAG_LABELS[flag], () => {
    for (const id of editor.state.selectedIds) editor.updateNodeWithUndo(id, changes, FLAG_LABELS[flag]);
  });
}

interface LayerShortcut {
  code: string;
  /** Delete and Backspace are bare keys; every other layer command needs Cmd or Ctrl. */
  command: boolean;
  shift?: boolean;
  alt?: boolean;
  /** Without a selection the key is left to the platform (for example Select all still runs). */
  needsSelection: boolean;
  run: (editor: Editor) => void;
}

/** Figma's layer shortcuts; the context menu advertises the same keys. Matched by physical key because Option and Shift change `event.key`. */
const SHORTCUTS: readonly LayerShortcut[] = [
  { code: 'Backspace', command: false, needsSelection: true, run: (editor) => editor.deleteSelected() },
  { code: 'Delete', command: false, needsSelection: true, run: (editor) => editor.deleteSelected() },
  { code: 'KeyA', command: true, needsSelection: false, run: (editor) => editor.selectAll() },
  { code: 'KeyD', command: true, needsSelection: true, run: (editor) => editor.duplicateSelected() },
  { code: 'BracketRight', command: true, needsSelection: true, run: (editor) => editor.bringForward() },
  { code: 'BracketLeft', command: true, needsSelection: true, run: (editor) => editor.sendBackward() },
  { code: 'BracketRight', command: true, alt: true, needsSelection: true, run: (editor) => editor.bringToFront() },
  { code: 'BracketLeft', command: true, alt: true, needsSelection: true, run: (editor) => editor.sendToBack() },
  { code: 'KeyG', command: true, needsSelection: true, run: (editor) => editor.groupSelected() },
  { code: 'KeyG', command: true, alt: true, needsSelection: true, run: (editor) => editor.frameSelection() },
  { code: 'KeyG', command: true, shift: true, needsSelection: true, run: (editor) => editor.ungroupSelected() },
  { code: 'KeyL', command: true, shift: true, needsSelection: true, run: (editor) => toggleSelectionFlag(editor, 'locked') },
  { code: 'KeyH', command: true, shift: true, needsSelection: true, run: (editor) => toggleSelectionFlag(editor, 'visible') },
];

/** Runs the layer command bound to this key press, and reports whether one was. The caller owns focus and authority checks. */
export function runLayerShortcut(event: KeyboardEvent, editor: Editor): boolean {
  const command = event.metaKey || event.ctrlKey;
  const match = SHORTCUTS.find((item) => item.code === event.code && item.command === command
    && Boolean(item.shift) === event.shiftKey && Boolean(item.alt) === event.altKey);
  if (!match || (match.needsSelection && editor.state.selectedIds.size === 0)) return false;
  // A selected guide owns Delete and Backspace (the input layer removes it).
  if (!match.command && editor.state.guides.selected) return false;
  event.preventDefault();
  match.run(editor);
  return true;
}
