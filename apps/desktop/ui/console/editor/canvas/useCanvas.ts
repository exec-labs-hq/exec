/**
 * React binding for the Plan Canvas.
 *
 * The CodeMirror document is the single source of truth: `value` seeds it,
 * external changes reconcile into it, and local edits flow out through
 * `onChange`. Everything else here is view plumbing that owns no app state.
 *
 * Four properties are load-bearing and easy to break:
 *
 * 1. Configuration changes go through Compartments, never a rebuild. Rebuilding
 *    the view discards the person's own document history.
 * 2. Person-initiated formatting remains one transaction, while harness-owned
 *    task updates stay outside person-controlled undo history.
 * 3. The theme's `dark` flag tracks the live appearance. CodeMirror layers a
 *    light base theme under any theme that does not declare itself dark, and
 *    that base theme paints editor-owned chrome we never named.
 * 4. Navigation moves the viewport, never the caret. A reviewer clicking a
 *    section in the rail is reading, and must not be dropped into edit mode.
 */
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { Compartment, EditorState, Prec, type Extension } from '@codemirror/state';
import { EditorView, keymap, placeholder as placeholderExtension } from '@codemirror/view';
import {
  defaultKeymap,
  history,
  historyKeymap,
  redo as redoCommand,
  undo as undoCommand,
} from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { syntaxTree } from '@codemirror/language';
import { GFM } from '@lezer/markdown';
import { canvasTheme } from './theme.js';
import { blockLayout } from './decorations/blockLayout.js';
import { concealMarkers } from './decorations/concealMarkers.js';
import { harnessChecklistAnnotations, protectHarnessChecklist } from './checklist-guard.js';
import { taskList } from './decorations/taskList.js';
import { tableDecorations } from './decorations/table.js';
import { appendHighlight, setAppendHighlight } from './decorations/appendHighlight.js';
import { blockWidgets } from './blocks/blockWidgets.js';
import { clearRenderCache } from './blocks/renderQueue.js';
import { resetMermaidTheme } from './blocks/mermaid.js';
import {
  deriveStructure,
  headingAt,
  blockAt,
  blockByAddress,
  EMPTY_STRUCTURE,
  type CanvasBlock,
  type CanvasHeading,
  type CanvasStructure,
} from './structure/model.js';
import { applyPlanEdits, EDIT_HIGHLIGHT_MS, type PlanEdit, type PlanEditResult } from './protocol/edits.js';
import { insertLink, toggleInlineMark } from './markdown-ops.js';

/** How long a freshly written region stays washed. */
export const APPEND_HIGHLIGHT_MS = EDIT_HIGHLIGHT_MS;

/** How long structure recomputation waits after the last keystroke. */
const STRUCTURE_DEBOUNCE_MS = 200;

/** Where a heading lands when navigated to: below the header, not flush to it. */
export const HEADING_SCROLL_OFFSET = 96;

/** Source mode shows the exact bytes; document mode renders them. */
export type CanvasDisplay = 'document' | 'source';

export interface EditorRange {
  text: string;
  from: number;
  to: number;
}

export interface CanvasApi {
  /** Insert harness text at `at` as one atomic transaction, washed and scrolled to. */
  insertText: (at: number, text: string) => boolean;
  length: () => number;
  /** Scroll the first occurrence of `text` into view and wash it. */
  revealText: (text: string) => boolean;
  range: () => EditorRange | null;
  applyRange: (next: EditorRange) => boolean;
  undo: () => boolean;
  redo: () => boolean;
  focus: () => void;
  /**
   * Put the caret at the end of the document and focus it, for a click on the
   * empty space below the last line.
   */
  focusEnd: () => void;

  /** The document's headings, for the rail's Contents list. */
  headings: () => CanvasHeading[];
  /** The full derived structure, computed fresh. Never cache the result. */
  structure: () => CanvasStructure;
  /** The block containing a document offset, for turning a finding into an edit. */
  blockAtPos: (pos: number) => CanvasBlock | null;
  /** The block a line belongs to, 1-based, as review findings report lines. */
  blockAtLine: (line: number) => CanvasBlock | null;
  /** Apply structured edits as one transaction under the hash guard. */
  applyEdits: (edits: readonly PlanEdit[]) => PlanEditResult;
  /**
   * Scroll a heading into view and wash it, without moving the caret or taking
   * focus. Returns false when the address is not a heading in this document.
   */
  scrollToHeading: (address: string, topOffset?: number) => boolean;
  /** Switch between rendered and raw presentation. */
  setDisplay: (display: CanvasDisplay) => void;
}

export interface UseCanvasOptions {
  value: string;
  onChange?: (value: string) => void;
  onSelectionChange?: (selection: { section: string; text: string } | null) => void;
  readOnly?: boolean;
  placeholder?: string;
  /** Live appearance. Drives the CodeMirror base theme and diagram palettes. */
  dark: boolean;
  /** Fired when the derived structure changes, debounced. */
  onStructureChange?: (structure: CanvasStructure) => void;
  /** Fired with the address of the section currently being read. */
  onActiveHeadingChange?: (address: string | null) => void;
  /** Mount-time setting that keeps canonical Plan tasks agent-owned when true. */
  protectChecklist?: boolean;
  /** Called when a human edit would change a canonical plan task line. */
  onChecklistEditBlocked?: () => void;
  /** Invoked by Cmd/Ctrl+S only when this specific editor is focused. */
  onSaveRequest?: () => void;
}

export interface CanvasBinding {
  containerRef: (element: HTMLDivElement | null) => void;
  api: CanvasApi;
}

/** Run a text transform over the current selection as one undoable step. */
function applyTransform(view: EditorView, transform: (range: EditorRange) => EditorRange): boolean {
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

/** Narrow a whole-document replacement to the region that actually differs. */
function minimalSplice(current: string, next: string): { from: number; to: number; insert: string } {
  let prefix = 0;
  while (prefix < current.length && prefix < next.length && current[prefix] === next[prefix]) {
    prefix += 1;
  }
  let suffix = 0;
  const limit = Math.min(current.length, next.length) - prefix;
  while (suffix < limit && current[current.length - 1 - suffix] === next[next.length - 1 - suffix]) {
    suffix += 1;
  }
  return { from: prefix, to: current.length - suffix, insert: next.slice(prefix, next.length - suffix) };
}

/** Nearest preceding heading text for a position, or '' when there is none. */
function sectionAt(state: EditorState, position: number): string {
  for (let line = state.doc.lineAt(position).number; line >= 1; line -= 1) {
    const heading = state.doc.line(line).text.match(/^#{1,6}\s+(.+)$/)?.[1];
    if (heading) return heading.trim().slice(0, 512);
  }
  return '';
}

/**
 * The scrolling ancestor of `element`.
 *
 * The canvas deliberately does not scroll itself: the page owns one scroll
 * surface so the docked composer's measured clearance stays correct. That means
 * scroll-spy and scroll-to have to talk to whichever ancestor actually moves.
 */
function scrollParentOf(element: HTMLElement): HTMLElement {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const overflow = getComputedStyle(node).overflowY;
    if (overflow === 'auto' || overflow === 'scroll') return node;
  }
  return document.scrollingElement as HTMLElement ?? document.body;
}

function buildExtensions(
  presentation: Compartment,
  editability: Compartment,
  placeholderText: string | undefined,
  onChange: () => (value: string) => void,
  onSelectionChange: () => (selection: { section: string; text: string } | null) => void,
  onViewUpdate: () => (reason: 'edit' | 'parse') => void,
  protectChecklist: boolean,
  onChecklistEditBlocked?: () => void,
  onSaveRequest?: () => void,
): Extension[] {
  return [
    markdown({ base: markdownLanguage, extensions: [GFM] }),
    ...(protectChecklist ? [protectHarnessChecklist(onChecklistEditBlocked)] : []),
    appendHighlight(),
    EditorView.lineWrapping,
    history(),
    // These sit ahead of the default keymap because Mod-b and Mod-i are ours.
    Prec.high(
      keymap.of([
        { key: 'Mod-b', run: (view) => applyTransform(view, (range) => toggleInlineMark(range, '**')) },
        { key: 'Mod-i', run: (view) => applyTransform(view, (range) => toggleInlineMark(range, '*')) },
        { key: 'Mod-k', run: (view) => applyTransform(view, insertLink) },
        ...(onSaveRequest ? [{ key: 'Mod-s', run: () => { onSaveRequest(); return true; } }] : []),
      ]),
    ),
    keymap.of([...historyKeymap, ...defaultKeymap]),
    presentation.of([]),
    editability.of([]),
    placeholderText ? placeholderExtension(placeholderText) : [],
    EditorView.updateListener.of((update) => {
      if (update.docChanged) onChange()(update.state.doc.toString());
      if (update.selectionSet || update.docChanged) {
        const range = update.state.selection.main;
        if (range.empty) {
          onSelectionChange()(null);
        } else {
          onSelectionChange()({
            section: sectionAt(update.state, range.from),
            text: update.state.sliceDoc(range.from, range.to).slice(0, 2048),
          });
        }
      }
      // The parse is incremental, so a large document can finish parsing after
      // it is mounted. Without this the outline would stay empty until the
      // first keystroke, on exactly the documents most worth navigating.
      const parsed = syntaxTree(update.startState) !== syntaxTree(update.state);
      if (update.docChanged || update.selectionSet || parsed) {
        onViewUpdate()(update.docChanged || parsed ? 'parse' : 'edit');
      }
    }),
  ];
}

/**
 * Source mode looks like source: same document, same width, monospaced.
 *
 * This is Developer mode in a Markdown workspace tab, and it is the half of
 * that toggle where the markers are meant to be visible. Preview is a separate
 * rendered view rather than a styled editor, because a table is a layout and no
 * amount of decoration turns a row of pipes into one.
 */
const sourceAppearance = EditorView.theme({
  '.cm-scroller': { fontFamily: 'var(--font-mono)', lineHeight: '1.7' },
  '.cm-content': { fontSize: '13.5px' },
});

/** Everything that depends on the appearance and the display mode. */
function presentationExtension(dark: boolean, display: CanvasDisplay, readOnly: boolean): Extension {
  // Source mode is the same view with every decoration switched off, so the
  // undo history survives the toggle. A second view would discard it.
  // `concealMarkers` stays on in both: the task marker it hides is Exec's own
  // bookkeeping, not Markdown a person wrote, so it is noise in source too.
  if (display === 'source') {
    return [canvasTheme(dark), sourceAppearance, concealMarkers()];
  }
  return [
    canvasTheme(dark),
    blockLayout(),
    tableDecorations(),
    taskList(),
    concealMarkers(),
    blockWidgets(dark),
  ];
}

/** Everything that changes when the document becomes writable, or stops being. */
function editabilityExtension(readOnly: boolean): Extension {
  return [EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)];
}

export function useCanvas(options: UseCanvasOptions): CanvasBinding {
  const {
    value,
    onChange,
    onSelectionChange,
    readOnly = false,
    placeholder,
    dark,
    onStructureChange,
    onActiveHeadingChange,
    protectChecklist = true,
    onChecklistEditBlocked,
    onSaveRequest,
  } = options;

  const viewRef = useRef<EditorView | null>(null);
  const presentationRef = useRef<Compartment>(new Compartment());
  const editabilityRef = useRef<Compartment>(new Compartment());
  const highlightTimerRef = useRef(0);
  const structureTimerRef = useRef(0);
  const activeHeadingRef = useRef<string | null>(null);
  const spyFrameRef = useRef(0);
  const displayRef = useRef<CanvasDisplay>('document');
  const structureRef = useRef<CanvasStructure>(EMPTY_STRUCTURE);

  // Callbacks are read through refs so the container callback never depends on
  // them. A dependency there would rebuild the view and take history with it.
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onSelectionChangeRef = useRef(onSelectionChange);
  onSelectionChangeRef.current = onSelectionChange;
  const onStructureChangeRef = useRef(onStructureChange);
  onStructureChangeRef.current = onStructureChange;
  const onActiveHeadingChangeRef = useRef(onActiveHeadingChange);
  onActiveHeadingChangeRef.current = onActiveHeadingChange;
  const valueRef = useRef(value);
  valueRef.current = value;
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;
  const darkRef = useRef(dark);
  darkRef.current = dark;
  const onChecklistEditBlockedRef = useRef(onChecklistEditBlocked);
  onChecklistEditBlockedRef.current = onChecklistEditBlocked;
  const onSaveRequestRef = useRef(onSaveRequest);
  onSaveRequestRef.current = onSaveRequest;

  /** Recompute the structure and publish it if a consumer is listening. */
  const publishStructure = useCallback((): void => {
    const view = viewRef.current;
    if (!view) return;
    structureRef.current = deriveStructure(view.state);
    onStructureChangeRef.current?.(structureRef.current);
  }, []);

  /**
   * Publish which section is being read.
   *
   * Throttled to one frame and emitted only on change, so scrolling a long plan
   * does not re-render the rail once per pixel.
   */
  const publishActiveHeading = useCallback((): void => {
    if (spyFrameRef.current) return;
    spyFrameRef.current = window.requestAnimationFrame(() => {
      spyFrameRef.current = 0;
      const view = viewRef.current;
      const listener = onActiveHeadingChangeRef.current;
      if (!view || !listener) return;
      const scroller = scrollParentOf(view.dom);
      const top = scroller.getBoundingClientRect().top + HEADING_SCROLL_OFFSET;
      const pos = view.posAtCoords({ x: view.dom.getBoundingClientRect().left + 8, y: top }, false);
      const heading = headingAt(structureRef.current, pos ?? 0);
      const address = heading?.address ?? null;
      if (address === activeHeadingRef.current) return;
      activeHeadingRef.current = address;
      listener(address);
    });
  }, []);

  const containerRef = useCallback(
    (element: HTMLDivElement | null) => {
      if (!element) {
        window.clearTimeout(highlightTimerRef.current);
        window.clearTimeout(structureTimerRef.current);
        window.cancelAnimationFrame(spyFrameRef.current);
        spyFrameRef.current = 0;
        viewRef.current?.destroy();
        viewRef.current = null;
        return;
      }
      if (viewRef.current) return;

      const view = new EditorView({
        parent: element,
        state: EditorState.create({
          doc: valueRef.current,
          extensions: buildExtensions(
            presentationRef.current,
            editabilityRef.current,
            placeholder,
            () => (next) => onChangeRef.current?.(next),
            () => (selection) => onSelectionChangeRef.current?.(selection),
            () => (reason) => {
              // Structure is debounced: it is read by the rail, and the rail
              // does not need to track a person mid-word.
              if (reason === 'parse') {
                window.clearTimeout(structureTimerRef.current);
                structureTimerRef.current = window.setTimeout(
                  publishStructure,
                  STRUCTURE_DEBOUNCE_MS,
                );
              }
              publishActiveHeading();
            },
            protectChecklist,
            () => onChecklistEditBlockedRef.current?.(),
            onSaveRequestRef.current ? () => onSaveRequestRef.current?.() : undefined,
          ),
        }),
      });
      viewRef.current = view;

      // Mounting and later reconfiguring follow exactly the same path, so a
      // surface that mounts read-only cannot diverge from one that becomes it.
      view.dispatch({
        effects: [
          presentationRef.current.reconfigure(
            presentationExtension(darkRef.current, displayRef.current, readOnlyRef.current),
          ),
          editabilityRef.current.reconfigure(editabilityExtension(readOnlyRef.current)),
        ],
      });
      publishStructure();
      publishActiveHeading();
    },
    // `placeholder` is structural: set once per surface, never animated.
    // Checklist ownership is a mount-time document contract. Reconfiguring it
    // mid-edit would make one plan's task ownership depend on render timing.
    [placeholder, protectChecklist, publishActiveHeading, publishStructure],
  );

  // Scroll-spy listens on the ancestor that actually scrolls, because the
  // canvas itself deliberately does not.
  useEffect(() => {
    const view = viewRef.current;
    if (!view || !onActiveHeadingChange) return;
    const scroller = scrollParentOf(view.dom);
    const onScroll = (): void => publishActiveHeading();
    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => scroller.removeEventListener('scroll', onScroll);
  }, [onActiveHeadingChange, publishActiveHeading]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: [
        presentationRef.current.reconfigure(presentationExtension(dark, displayRef.current, readOnly)),
        editabilityRef.current.reconfigure(editabilityExtension(readOnly)),
      ],
    });
  }, [dark, readOnly]);

  // A palette change invalidates every rendered diagram: they were drawn with
  // the previous colours baked in.
  useEffect(() => {
    clearRenderCache();
    resetMermaidTheme();
  }, [dark]);

  // Reconcile an external value without clobbering local edits or echoing.
  // This path is for genuine reseeds; agent writes use the protocol.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (value === current) return;
    view.dispatch({
      changes: { from: 0, to: current.length, insert: value },
      annotations: harnessChecklistAnnotations,
    });
    publishStructure();
  }, [value, publishStructure]);

  useEffect(
    () => () => {
      window.clearTimeout(highlightTimerRef.current);
      window.clearTimeout(structureTimerRef.current);
      window.cancelAnimationFrame(spyFrameRef.current);
    },
    [],
  );

  const api = useMemo<CanvasApi>(() => {
    /**
     * Clear the current wash after the shared interval.
     *
     * One timer for the whole canvas, restarted by whichever write happened
     * last, so two writes in quick succession leave one fading region rather
     * than two competing timers racing to clear the same decoration.
     */
    const scheduleUnwash = (): void => {
      window.clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = window.setTimeout(() => {
        viewRef.current?.dispatch({ effects: setAppendHighlight.of(null) });
      }, APPEND_HIGHLIGHT_MS);
    };

    return {
      insertText: (at, text) => {
        const view = viewRef.current;
        if (!view || !text) return false;
        const from = Math.max(0, Math.min(at, view.state.doc.length));
        view.dispatch({
          changes: { from, to: from, insert: text },
          annotations: harnessChecklistAnnotations,
          selection: { anchor: from },
          effects: setAppendHighlight.of({ from, to: from + text.length }),
          scrollIntoView: true,
        });
        scheduleUnwash();
        return true;
      },
      length: () => viewRef.current?.state.doc.length ?? 0,
      revealText: (text) => {
        const view = viewRef.current;
        const needle = text.trim();
        if (!view || !needle) return false;
        const at = view.state.doc.toString().indexOf(needle);
        if (at < 0) return false;
        // Selecting rather than only scrolling means the next keystroke lands
        // where the person is looking.
        view.dispatch({
          selection: { anchor: at, head: at + needle.length },
          effects: setAppendHighlight.of({ from: at, to: at + needle.length }),
          scrollIntoView: true,
        });
        scheduleUnwash();
        view.focus();
        return true;
      },
      range: () => {
        const view = viewRef.current;
        if (!view) return null;
        const selection = view.state.selection.main;
        return { text: view.state.doc.toString(), from: selection.from, to: selection.to };
      },
      applyRange: (next) => {
        const view = viewRef.current;
        if (!view) return false;
        const applied = applyTransform(view, () => next);
        view.focus();
        return applied;
      },
      undo: () => (viewRef.current ? undoCommand(viewRef.current) : false),
      redo: () => (viewRef.current ? redoCommand(viewRef.current) : false),
      focus: () => viewRef.current?.focus(),
      focusEnd: () => {
        const view = viewRef.current;
        if (!view || view.state.readOnly) return;
        view.dispatch({ selection: { anchor: view.state.doc.length }, scrollIntoView: true });
        view.focus();
      },

      headings: () => structureRef.current.headings,
      // Computed fresh: a hash is only meaningful against the current bytes,
      // and a cached structure is exactly how a stale guard passes.
      structure: () => (viewRef.current ? deriveStructure(viewRef.current.state) : EMPTY_STRUCTURE),
      blockAtPos: (pos) => (viewRef.current ? blockAt(deriveStructure(viewRef.current.state), pos) : null),
      blockAtLine: (line) => {
        const view = viewRef.current;
        if (!view) return null;
        const clamped = Math.max(1, Math.min(line, view.state.doc.lines));
        return blockAt(deriveStructure(view.state), view.state.doc.line(clamped).from);
      },
      applyEdits: (edits) => {
        const view = viewRef.current;
        if (!view) return { ok: false, refusal: { reason: 'read_only' } };
        const result = applyPlanEdits(view, edits);
        if (result.ok) scheduleUnwash();
        return result;
      },
      scrollToHeading: (address, topOffset = HEADING_SCROLL_OFFSET) => {
        const view = viewRef.current;
        if (!view) return false;
        const heading = blockByAddress(deriveStructure(view.state), address);
        if (!heading || heading.level === 0) return false;

        const coords = view.coordsAtPos(heading.from);
        if (!coords) return false;
        const scroller = scrollParentOf(view.dom);
        const delta = coords.top - scroller.getBoundingClientRect().top - topOffset;
        // Reduced motion is respected by asking the platform, not by guessing:
        // an instant jump is the correct behaviour when it is requested.
        const smooth = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        scroller.scrollBy({ top: delta, behavior: smooth ? 'smooth' : 'auto' });

        // Wash only. No selection change and no focus call: this is navigation
        // for someone reading, and it must not put them into edit mode.
        view.dispatch({ effects: setAppendHighlight.of({ from: heading.from, to: heading.to }) });
        scheduleUnwash();
        return true;
      },
      setDisplay: (display) => {
        if (displayRef.current === display) return;
        displayRef.current = display;
        viewRef.current?.dispatch({
          effects: presentationRef.current.reconfigure(
            presentationExtension(darkRef.current, display, readOnlyRef.current),
          ),
        });
      },
    };
  }, []);

  return { containerRef, api };
}
