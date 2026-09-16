import { useEffect, useRef } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import type { Monaco } from '@monaco-editor/react';
import type { editor as MonacoEditor } from 'monaco-editor';

import type { ReviewFindingContext } from '../../../../entities/workspace-tab/model/types.js';

interface UseReviewFindingViewZoneOptions {
  content: string | null;
  diffEditorRef: React.MutableRefObject<MonacoEditor.IStandaloneDiffEditor | null>;
  finding: ReviewFindingContext | null;
  monaco: Monaco | null;
  onFixReviewFinding: (finding: ReviewFindingContext) => void;
  renderFinding: (finding: ReviewFindingContext, onFix: (finding: ReviewFindingContext) => void) => React.JSX.Element;
}

/** Mounts the supplied review action into Monaco and fully tears it down. */
export function useReviewFindingViewZone({ content, diffEditorRef, finding, monaco, onFixReviewFinding, renderFinding }: UseReviewFindingViewZoneOptions): void {
  const hasFindingFile = finding !== null && content !== null;
  const renderFindingRef = useRef(renderFinding);
  renderFindingRef.current = renderFinding;
  useEffect(() => {
    if (!hasFindingFile || !finding) return;
    const editor = diffEditorRef.current?.getModifiedEditor();
    const model = editor?.getModel();
    if (!editor || !model) return;

    const node = document.createElement('div');
    node.className = 'w-full min-w-0 px-3 pb-3 pt-2';
    node.style.zIndex = '10';
    const root = createRoot(node);
    const viewZone: MonacoEditor.IViewZone = {
      afterLineNumber: model.getLineCount(),
      heightInPx: 1,
      domNode: node,
      suppressMouseDown: false,
    };
    let zoneId: string | null = null;
    editor.changeViewZones((accessor) => { zoneId = accessor.addZone(viewZone); });
    const layoutViewZone = (): void => {
      node.style.width = `${editor.getLayoutInfo().contentWidth}px`;
      const height = node.scrollHeight;
      if (height === 0 || height === viewZone.heightInPx || zoneId === null) return;
      viewZone.heightInPx = Math.ceil(node.scrollHeight);
      const id = zoneId;
      editor.changeViewZones((accessor) => accessor.layoutZone(id));
    };
    flushSync(() => root.render(renderFindingRef.current(finding, onFixReviewFinding)));
    const resizeObserver = new ResizeObserver(() => layoutViewZone());
    resizeObserver.observe(node);
    const layoutSubscription = editor.onDidLayoutChange(layoutViewZone);
    editor.revealLineInCenter(model.getLineCount());
    const layoutFrame = window.requestAnimationFrame(layoutViewZone);
    const focusFrame = window.requestAnimationFrame(() => { node.querySelector<HTMLElement>('[tabindex="-1"]')?.focus(); });

    return () => {
      resizeObserver.disconnect();
      layoutSubscription.dispose();
      window.cancelAnimationFrame(layoutFrame);
      window.cancelAnimationFrame(focusFrame);
      root.unmount();
      if (zoneId !== null) {
        const id = zoneId;
        editor.changeViewZones((accessor) => accessor.removeZone(id));
      }
    };
  }, [content, diffEditorRef, finding, hasFindingFile, monaco, onFixReviewFinding]);
}
