import { useCallback, useEffect } from 'react';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { clearRenderCache } from '../blocks/renderQueue.js';
import { resetMermaidTheme } from '../blocks/mermaid.js';
import { harnessChecklistAnnotations } from '../checklist-guard.js';
import type { CanvasRuntimeRefs } from '../model/refs.js';
import type { UseCanvasOptions } from '../model/contracts.js';
import { buildExtensions, editabilityExtension, presentationExtension } from '../runtime/editor-extensions.js';

const STRUCTURE_DEBOUNCE_MS = 200;

/** Owns one CodeMirror view while applying display changes through Compartments. */
export function useCanvasRuntime(
  options: UseCanvasOptions,
  refs: CanvasRuntimeRefs,
  {
    publishActiveHeading,
    publishStructure,
  }: {
    publishActiveHeading: () => void;
    publishStructure: () => void;
  },
): (element: HTMLDivElement | null) => void {
  const readOnly = options.readOnly ?? false;
  const protectChecklist = options.protectChecklist ?? true;

  const containerRef = useCallback((element: HTMLDivElement | null) => {
    if (!element) {
      window.clearTimeout(refs.highlightTimerRef.current);
      window.clearTimeout(refs.structureTimerRef.current);
      window.cancelAnimationFrame(refs.spyFrameRef.current);
      refs.spyFrameRef.current = 0;
      refs.viewRef.current?.destroy();
      refs.viewRef.current = null;
      return;
    }
    if (refs.viewRef.current) return;
    const view = new EditorView({
      parent: element,
      state: EditorState.create({
        doc: refs.valueRef.current,
        extensions: buildExtensions(
          refs.presentationRef.current,
          refs.editabilityRef.current,
          options.placeholder,
          () => refs.onChangeRef.current,
          () => refs.onSelectionChangeRef.current,
          () => (reason) => {
            if (reason === 'parse') {
              window.clearTimeout(refs.structureTimerRef.current);
              refs.structureTimerRef.current = window.setTimeout(publishStructure, STRUCTURE_DEBOUNCE_MS);
            }
            publishActiveHeading();
          },
          protectChecklist,
          () => refs.onChecklistEditBlockedRef.current?.(),
          refs.onSaveRequestRef.current ? () => refs.onSaveRequestRef.current?.() : undefined,
        ),
      }),
    });
    refs.viewRef.current = view;
    view.dispatch({
      effects: [
        refs.presentationRef.current.reconfigure(
          presentationExtension(refs.darkRef.current, refs.displayRef.current, refs.readOnlyRef.current),
        ),
        refs.editabilityRef.current.reconfigure(editabilityExtension(refs.readOnlyRef.current)),
      ],
    });
    publishStructure();
    publishActiveHeading();
  }, [options.placeholder, protectChecklist, publishActiveHeading, publishStructure, refs]);

  useEffect(() => {
    refs.viewRef.current?.dispatch({
      effects: [
        refs.presentationRef.current.reconfigure(presentationExtension(options.dark, refs.displayRef.current, readOnly)),
        refs.editabilityRef.current.reconfigure(editabilityExtension(readOnly)),
      ],
    });
  }, [options.dark, readOnly, refs]);

  useEffect(() => {
    clearRenderCache();
    resetMermaidTheme();
  }, [options.dark]);

  useEffect(() => {
    const view = refs.viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (options.value === current) return;
    view.dispatch({
      changes: { from: 0, to: current.length, insert: options.value },
      annotations: harnessChecklistAnnotations,
    });
    publishStructure();
  }, [options.value, publishStructure, refs]);

  useEffect(() => () => {
    window.clearTimeout(refs.highlightTimerRef.current);
    window.clearTimeout(refs.structureTimerRef.current);
    window.cancelAnimationFrame(refs.spyFrameRef.current);
  }, [refs]);

  return containerRef;
}
