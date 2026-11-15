import { memo, useMemo } from 'react';

import { parseMarkup } from '../model/markup-parse.js';
import { initialState, resolveView } from '../model/resolve.js';
import { MAX_VIEW_SOURCE } from '../model/segments.js';
import { SetViewValueContext } from './actions-context.js';
import { BlockContext } from './block-context.js';
import { useViewState } from '../runtime/useViewState.js';
import { ViewTree } from './ViewRenderer.js';

interface IntelligentUiBlockProps {
  source: string;
  streaming: boolean;
  /** Remembers what the person changed. Without one, state lasts only while this block is mounted. */
  stateKey: string | null;
}

function SourceFallback({ source }: { source: string }): React.JSX.Element {
  return (
    <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-card border border-border bg-card p-3 type-mono text-muted-foreground [overflow-wrap:anywhere]">{source}</pre>
  );
}

/**
 * One interactive view the agent wrote. The source is parsed and checked on every update, so a view
 * still streaming in shows whatever is complete so far. Nothing in it is ever executed as code.
 */
export const IntelligentUiBlock = memo(function IntelligentUiBlock({ source, streaming, stateKey }: IntelligentUiBlockProps): React.JSX.Element {
  const tooLarge = source.length > MAX_VIEW_SOURCE;
  const document = useMemo(() => parseMarkup(tooLarge ? '' : source), [source, tooLarge]);
  const start = useMemo(() => initialState(document), [document]);
  const [state, setValue] = useViewState(stateKey, start.values);
  const view = useMemo(() => resolveView(document, state), [document, state]);
  const block = useMemo(() => ({ streaming, stateKey }), [streaming, stateKey]);

  if (tooLarge) return <SourceFallback source={source} />;
  if (view.elements.length === 0) {
    if (streaming) return <p className="text-[12px] text-muted-foreground" role="status">Building view</p>;
    return <SourceFallback source={source} />;
  }
  const partial = !streaming && start.diagnostics.length + view.diagnostics.length > 0;
  return (
    <SetViewValueContext.Provider value={setValue}>
      <BlockContext.Provider value={block}>
        <div role="group" aria-label="Interactive view" className="my-2 flex w-full min-w-0 flex-col gap-3">
          <ViewTree elements={view.elements} />
          {partial && <p className="text-[11.5px] text-muted-foreground">Part of this view could not be shown.</p>}
        </div>
      </BlockContext.Provider>
    </SetViewValueContext.Provider>
  );
});
