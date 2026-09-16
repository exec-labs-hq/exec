import { useMemo } from 'react';
import { redo as redoCommand, undo as undoCommand } from '@codemirror/commands';
import { blockAt, blockByAddress, deriveStructure, EMPTY_STRUCTURE } from '../structure/model.js';
import { setAppendHighlight } from '../decorations/appendHighlight.js';
import { harnessChecklistAnnotations } from '../checklist-guard.js';
import { applyPlanEdits } from '../protocol/edits.js';
import { APPEND_HIGHLIGHT_MS, HEADING_SCROLL_OFFSET } from '../model/constants.js';
import type { CanvasApi } from '../model/contracts.js';
import type { CanvasRuntimeRefs } from '../model/refs.js';
import { applyTransform, presentationExtension } from './editor-extensions.js';
import { scrollParentOf } from './scrolling.js';

/** Provides stable document actions without making the CodeMirror view stateful React data. */
export function useCanvasApi(refs: CanvasRuntimeRefs): CanvasApi {
  return useMemo<CanvasApi>(() => {
    const scheduleUnwash = (): void => {
      window.clearTimeout(refs.highlightTimerRef.current);
      refs.highlightTimerRef.current = window.setTimeout(() => {
        refs.viewRef.current?.dispatch({ effects: setAppendHighlight.of(null) });
      }, APPEND_HIGHLIGHT_MS);
    };
    return {
      insertText: (at, text) => {
        const view = refs.viewRef.current;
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
      length: () => refs.viewRef.current?.state.doc.length ?? 0,
      revealText: (text) => {
        const view = refs.viewRef.current;
        const needle = text.trim();
        if (!view || !needle) return false;
        const at = view.state.doc.toString().indexOf(needle);
        if (at < 0) return false;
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
        const view = refs.viewRef.current;
        if (!view) return null;
        const selection = view.state.selection.main;
        return { text: view.state.doc.toString(), from: selection.from, to: selection.to };
      },
      applyRange: (next) => {
        const view = refs.viewRef.current;
        if (!view) return false;
        const applied = applyTransform(view, () => next);
        view.focus();
        return applied;
      },
      undo: () => (refs.viewRef.current ? undoCommand(refs.viewRef.current) : false),
      redo: () => (refs.viewRef.current ? redoCommand(refs.viewRef.current) : false),
      focus: () => refs.viewRef.current?.focus(),
      focusEnd: () => {
        const view = refs.viewRef.current;
        if (!view || view.state.readOnly) return;
        view.dispatch({ selection: { anchor: view.state.doc.length }, scrollIntoView: true });
        view.focus();
      },
      headings: () => refs.structureRef.current.headings,
      structure: () => (refs.viewRef.current ? deriveStructure(refs.viewRef.current.state) : EMPTY_STRUCTURE),
      blockAtPos: (position) => (
        refs.viewRef.current ? blockAt(deriveStructure(refs.viewRef.current.state), position) : null
      ),
      blockAtLine: (line) => {
        const view = refs.viewRef.current;
        if (!view) return null;
        const clamped = Math.max(1, Math.min(line, view.state.doc.lines));
        return blockAt(deriveStructure(view.state), view.state.doc.line(clamped).from);
      },
      applyEdits: (edits) => {
        const view = refs.viewRef.current;
        if (!view) return { ok: false, refusal: { reason: 'read_only' } };
        const result = applyPlanEdits(view, edits);
        if (result.ok) scheduleUnwash();
        return result;
      },
      scrollToHeading: (address, topOffset = HEADING_SCROLL_OFFSET) => {
        const view = refs.viewRef.current;
        if (!view) return false;
        const heading = blockByAddress(deriveStructure(view.state), address);
        if (!heading || heading.level === 0) return false;
        const coords = view.coordsAtPos(heading.from);
        if (!coords) return false;
        const scroller = scrollParentOf(view.dom);
        const delta = coords.top - scroller.getBoundingClientRect().top - topOffset;
        const smooth = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        scroller.scrollBy({ top: delta, behavior: smooth ? 'smooth' : 'auto' });
        view.dispatch({ effects: setAppendHighlight.of({ from: heading.from, to: heading.to }) });
        scheduleUnwash();
        return true;
      },
      setDisplay: (display) => {
        if (refs.displayRef.current === display) return;
        refs.displayRef.current = display;
        refs.viewRef.current?.dispatch({
          effects: refs.presentationRef.current.reconfigure(
            presentationExtension(refs.darkRef.current, display, refs.readOnlyRef.current),
          ),
        });
      },
    };
  }, [refs]);
}
