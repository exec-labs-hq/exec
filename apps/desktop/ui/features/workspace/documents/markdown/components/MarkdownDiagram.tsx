import { useEffect, useMemo, useRef } from 'react';

import { useThemeMode } from '../../../../../components/AppTheme.js';
import '../../canvas/blocks/mermaid.js';
import {
  mountMermaidCanvas,
  type MermaidCanvasHandle,
} from '../../canvas/blocks/mermaidCanvas.js';
import { openMermaidFullscreen } from '../../canvas/blocks/mermaidFullscreen.js';
import { renderBlockSync } from '../../canvas/blocks/renderQueue.js';
import { modalityFor, type BlockRenderResult } from '../../canvas/blocks/registry.js';

export interface MarkdownDiagramProps {
  info: string;
  source: string;
  fenceText?: string;
  onSourceChange?: (nextFence: string) => void;
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function buildInitialMarkup(result: BlockRenderResult): string {
  if (result.kind === 'svg') {
    return `<div class="cm-mermaid-canvas-viewport"><div class="cm-mermaid-canvas-stage">${result.svg}</div></div>`;
  }
  return (
    '<div class="cm-mermaid-canvas-viewport"><div class="cm-mermaid-canvas-stage">'
    + '<div class="cm-mermaid-canvas-error" role="status">'
    + '<div class="cm-mermaid-canvas-error-title">Can\u2019t draw this diagram</div>'
    + `<pre class="cm-mermaid-canvas-error-msg">${escapeHtml(result.message)}</pre>`
    + '</div></div></div>'
  );
}

/** A fenced diagram rendered synchronously with Pele inside an interactive pan/zoom canvas. */
export function MarkdownDiagram({
  info,
  source,
  fenceText,
  onSourceChange,
}: MarkdownDiagramProps): React.JSX.Element {
  const { mode } = useThemeMode();
  const dark = mode === 'dark';
  const modality = modalityFor(info);
  const trimmedSource = source.trim();
  const canonicalFence = fenceText ?? `\`\`\`${info || 'mermaid'}\n${trimmedSource}\n\`\`\``;

  const result = useMemo<BlockRenderResult>(
    () => (
      modality
        ? renderBlockSync(modality, trimmedSource, { dark })
        : { kind: 'error', message: 'Unsupported diagram.' }
    ),
    [modality, trimmedSource, dark],
  );

  const ariaLabel = useMemo(() => {
    const firstLine = trimmedSource.split('\n', 1)[0]?.trim() ?? '';
    return firstLine ? `Mermaid diagram: ${firstLine}` : 'Mermaid diagram';
  }, [trimmedSource]);

  const hostRef = useRef<HTMLDivElement | null>(null);
  const handleRef = useRef<MermaidCanvasHandle | null>(null);
  const sourceRef = useRef(canonicalFence);
  const resultRef = useRef(result);
  const ariaLabelRef = useRef(ariaLabel);
  const onSourceChangeRef = useRef(onSourceChange);
  sourceRef.current = canonicalFence;
  resultRef.current = result;
  ariaLabelRef.current = ariaLabel;
  onSourceChangeRef.current = onSourceChange;

  const editable = Boolean(onSourceChange);

  const initialHtmlRef = useRef<{ __html: string } | null>(null);
  if (initialHtmlRef.current === null) {
    initialHtmlRef.current = { __html: buildInitialMarkup(result) };
  }

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const handle = mountMermaidCanvas(host, {
      diagram: resultRef.current,
      ariaLabel: ariaLabelRef.current,
      source: sourceRef.current,
      onSourceChange: editable ? (next) => onSourceChangeRef.current?.(next) : undefined,
      onExpand: (latestSource, latestLabel) => openMermaidFullscreen(latestSource, latestLabel),
    });
    handleRef.current = handle;
    return () => {
      handle.destroy();
      handleRef.current = null;
    };
  }, [editable]);

  useEffect(() => {
    handleRef.current?.updateSource(result, canonicalFence, ariaLabel);
  }, [result, canonicalFence, ariaLabel]);

  return (
    <figure className="exec-doc-diagram cm-mermaid-widget" aria-label="Diagram">
      <div
        ref={hostRef}
        className="cm-mermaid-canvas"
        tabIndex={0}
        dangerouslySetInnerHTML={initialHtmlRef.current}
      />
    </figure>
  );
}
