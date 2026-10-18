import { Compartment, EditorState, Prec, type Extension } from '@codemirror/state';
import { EditorView, keymap, placeholder as placeholderExtension } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { syntaxTree } from '@codemirror/language';
import { GFM, Subscript, Superscript } from '@lezer/markdown';
import { mathMarkdownExtension } from '../../markdown/model/math-extension.js';
import { canvasTheme } from '../theme/public.js';
import { blockLayout } from '../decorations/blockLayout.js';
import { concealMarkers } from '../decorations/concealMarkers.js';
import { protectHarnessChecklist } from '../checklist-guard.js';
import { taskList } from '../decorations/taskList.js';
import { tableDecorations } from '../decorations/table.js';
import { appendHighlight } from '../decorations/appendHighlight.js';
import { blockWidgets } from '../blocks/blockWidgets.js';
import { insertLink, toggleInlineMark } from '../markdown-ops.js';
import type { CanvasDisplay, EditorRange } from '../model/contracts.js';

export function applyTransform(
  view: EditorView,
  transform: (range: EditorRange) => EditorRange,
): boolean {
  if (view.state.readOnly) return false;
  const selection = view.state.selection.main;
  const current = view.state.doc.toString();
  const next = transform({ text: current, from: selection.from, to: selection.to });
  view.dispatch({
    changes: current === next.text ? undefined : minimalSplice(current, next.text),
    selection: {
      anchor: Math.min(next.from, next.text.length),
      head: Math.min(next.to, next.text.length),
    },
    scrollIntoView: true,
  });
  return true;
}

function minimalSplice(current: string, next: string): { from: number; to: number; insert: string } {
  let prefix = 0;
  while (prefix < current.length && prefix < next.length && current[prefix] === next[prefix]) prefix += 1;
  let suffix = 0;
  const limit = Math.min(current.length, next.length) - prefix;
  while (suffix < limit && current[current.length - 1 - suffix] === next[next.length - 1 - suffix]) {
    suffix += 1;
  }
  return { from: prefix, to: current.length - suffix, insert: next.slice(prefix, next.length - suffix) };
}

function sectionAt(state: EditorState, position: number): string {
  for (let line = state.doc.lineAt(position).number; line >= 1; line -= 1) {
    const heading = state.doc.line(line).text.match(/^#{1,6}\s+(.+)$/)?.[1];
    if (heading) return heading.trim().slice(0, 512);
  }
  return '';
}

export function buildExtensions(
  presentation: Compartment,
  editability: Compartment,
  placeholderText: string | undefined,
  onChange: () => ((value: string) => void) | undefined,
  onSelectionChange: () => ((selection: { section: string; text: string } | null) => void) | undefined,
  onViewUpdate: () => (reason: 'edit' | 'parse') => void,
  protectChecklist: boolean,
  onChecklistEditBlocked?: () => void,
  onSaveRequest?: () => void,
): Extension[] {
  return [
    markdown({ base: markdownLanguage, extensions: [GFM, Superscript, Subscript, mathMarkdownExtension] }),
    ...(protectChecklist ? [protectHarnessChecklist(onChecklistEditBlocked)] : []),
    appendHighlight(),
    EditorView.lineWrapping,
    history(),
    Prec.high(keymap.of([
      { key: 'Mod-b', run: (view) => applyTransform(view, (range) => toggleInlineMark(range, '**')) },
      { key: 'Mod-i', run: (view) => applyTransform(view, (range) => toggleInlineMark(range, '*')) },
      { key: 'Mod-k', run: (view) => applyTransform(view, insertLink) },
      ...(onSaveRequest ? [{ key: 'Mod-s', run: () => { onSaveRequest(); return true; } }] : []),
    ])),
    keymap.of([...historyKeymap, ...defaultKeymap]),
    presentation.of([]),
    editability.of([]),
    placeholderText ? placeholderExtension(placeholderText) : [],
    EditorView.updateListener.of((update) => {
      if (update.docChanged) onChange()?.(update.state.doc.toString());
      if (update.selectionSet || update.docChanged) {
        const range = update.state.selection.main;
        onSelectionChange()?.(range.empty
          ? null
          : {
              section: sectionAt(update.state, range.from),
              text: update.state.sliceDoc(range.from, range.to).slice(0, 2048),
            });
      }
      const parsed = syntaxTree(update.startState) !== syntaxTree(update.state);
      if (update.docChanged || update.selectionSet || parsed) {
        onViewUpdate()(update.docChanged || parsed ? 'parse' : 'edit');
      }
    }),
  ];
}

const sourceAppearance = EditorView.theme({
  '.cm-scroller': { fontFamily: 'var(--font-mono)', lineHeight: '1.7' },
  '.cm-content': { fontSize: '13.5px' },
});

export function presentationExtension(
  dark: boolean,
  display: CanvasDisplay,
  _readOnly: boolean,
): Extension {
  if (display === 'source') return [canvasTheme(dark), sourceAppearance, concealMarkers()];
  return [
    canvasTheme(dark),
    blockLayout(),
    tableDecorations(),
    taskList(),
    concealMarkers(),
    blockWidgets(dark),
  ];
}

export function editabilityExtension(readOnly: boolean): Extension {
  return [EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)];
}
