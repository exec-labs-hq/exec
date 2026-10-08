import { useEffect, useState } from 'react';

import { useThemeMode } from '../../../../../components/AppTheme.js';
import '../../canvas/blocks/mermaid.js';
import { cachedRender, renderBlock } from '../../canvas/blocks/renderQueue.js';
import { modalityFor, type BlockRenderResult } from '../../canvas/blocks/registry.js';

/** A fenced diagram drawn at the full width of its container. */
export function MarkdownDiagram({ info, source }: { info: string; source: string }): React.JSX.Element {
  const { mode } = useThemeMode();
  const dark = mode === 'dark';
  const modality = modalityFor(info);
  const [result, setResult] = useState<BlockRenderResult | null>(
    () => (modality ? cachedRender(modality, source, { dark }) : null),
  );

  useEffect(() => {
    if (!modality) return;
    let live = true;
    void renderBlock(modality, source, { dark }).then((next) => { if (live) setResult(next); });
    return () => { live = false; };
  }, [modality, source, dark]);

  if (result?.kind === 'svg') {
    return <figure className="exec-doc-diagram" aria-label="Diagram" dangerouslySetInnerHTML={{ __html: result.svg }} />;
  }
  return (
    <figure className="exec-doc-diagram exec-doc-diagram-message" aria-live="polite">
      {result?.kind === 'error' ? result.message : 'Drawing…'}
    </figure>
  );
}
