import { LazySurfaceBoundary, lazyWithRetry } from '../../../../../components/LazySurface.js';
import { LoadingIndicator } from '../../../../../components/LoadingIndicator.js';

export interface MarkdownDiagramProps {
  info: string;
  source: string;
  fenceText?: string;
  onSourceChange?: (nextFence: string) => void;
}

const LazyMarkdownDiagramImpl = lazyWithRetry(() => import('./MarkdownDiagramImpl.js'));

/** Lazy boundary for a fenced Mermaid diagram inside an interactive pan/zoom canvas. */
export function MarkdownDiagram(props: MarkdownDiagramProps): React.JSX.Element {
  const { info, source } = props;
  return (
    <LazySurfaceBoundary
      resetKeys={[info, source]}
      fallback={
        <figure
          className="exec-doc-diagram cm-mermaid-widget flex min-h-24 items-center justify-center rounded-card border border-border bg-muted/30 p-4"
          aria-label="Diagram"
          aria-busy="true"
        >
          <LoadingIndicator size="sm" label="Loading diagram" />
        </figure>
      }
    >
      <LazyMarkdownDiagramImpl {...props} />
    </LazySurfaceBoundary>
  );
}
