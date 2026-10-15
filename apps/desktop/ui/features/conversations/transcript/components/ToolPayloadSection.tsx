import type { OpenOutputBlock } from '../model/output-open.js';
import { Icon } from '@astryxdesign/core/Icon';
import { useEffect, useMemo, useRef } from 'react';

import { ChevronDownGlyph } from '../../../../components/icons/index.js';
import { toolResultEntries } from '../model/tool-presentation/entries.js';
import { presentToolSection, type ToolIoSection } from '../model/tool-presentation.js';
import { ToolPayloadCodeBlock } from './ToolPayloadCodeBlock.js';
import { useToolDisclosure } from '../runtime/tool-disclosure.js';
import { useOutputCopy } from '../runtime/useOutputCopy.js';
import { useToolArtifactPreview } from '../runtime/useToolArtifactPreview.js';

/** One Input or Output document, with one preview and one full-viewer action. */
export function ToolPayloadSection({
  section,
  failed,
  onOpenOutput,
}: {
  section: ToolIoSection;
  failed: boolean;
  onOpenOutput?: OpenOutputBlock;
}): React.JSX.Element {
  const [open, setOpen] = useToolDisclosure(failed);
  const { previews, loading } = useToolArtifactPreview(section, open);
  const { block, presented, parts } = useMemo(() => presentToolSection(section, failed, previews), [section, failed, previews]);
  // A preview arriving must not cancel copying unchanged full content.
  const document = useMemo(() => presentToolSection(section, failed), [section, failed]);
  const sources = useMemo(() => document.parts
    ?? [{ body: document.presented.body, artifactId: document.presented.artifactId }], [document]);
  const copy = useOutputCopy(sources);
  const incomplete = useMemo(() => toolResultEntries(section.blocks)
    .some(({ full }) => full.semanticType.endsWith('.preview')), [section]);
  const empty = sources.every((source) => source.body !== null
    ? source.body.trim().length === 0
    : source.artifactId !== null && previews.get(source.artifactId) === '');
  const hasPreview = presented.lines.some((line) => line.text.length > 0);
  const message = empty ? `No ${section.title.toLowerCase()} content.`
    : hasPreview ? null : loading ? 'Loading preview...' : 'Preview unavailable. Open the full output.';
  const announced = useRef(failed);
  useEffect(() => {
    if (failed && !announced.current) {
      announced.current = true;
      setOpen(true);
    }
  }, [failed, setOpen]);

  return (
    <div className="flex min-w-0 flex-col">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
        className="flex h-5 w-full min-w-0 items-center gap-1.5 rounded-sm px-[3px] text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span
          aria-hidden="true"
          className={`flex size-3 shrink-0 items-center justify-center text-icon-secondary transition-transform duration-(--duration-fast) ${open ? 'rotate-0' : '-rotate-90'}`}
        >
          <Icon icon={ChevronDownGlyph} size="xsm" color="inherit" />
        </span>
        <span
          className="type-hint normal-case tracking-normal text-muted-foreground"
        >
          {section.title}
        </span>
      </button>

      <div
        className="grid grid-cols-[minmax(0,1fr)] transition-[grid-template-rows,opacity] duration-(--duration-medium) ease-(--ease-emphasized)"
        style={{ gridTemplateRows: open ? '1fr' : '0fr', opacity: open ? 1 : 0 }}
        aria-hidden={!open}
        inert={!open}
      >
        <div className="min-w-0 min-h-0 overflow-hidden">
          <div className="flex min-w-0 flex-col pb-0.5">
            <ToolPayloadCodeBlock presented={presented} onCopy={() => { void copy.copy(); }}
              copyState={copy.state} copyError={copy.error} empty={empty} message={message}
              unavailable={incomplete ? 'Complete content is not available yet.' : null} />
            {onOpenOutput && !empty && !incomplete && (
              <button type="button" aria-label={`Show all ${section.title.toLowerCase()}`}
                onClick={() => parts ? onOpenOutput(block, section.title, presented.body, parts)
                  : onOpenOutput(block, section.title, presented.body)}
                className="ml-4 mt-1 w-fit rounded-sm text-left type-hint normal-case tracking-normal text-muted-foreground underline decoration-transparent underline-offset-2 transition-colors duration-(--duration-fast) hover:text-foreground hover:decoration-current focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                {presented.truncated && presented.body !== null && presented.totalLines > 1
                  ? `Show all ${presented.totalLines} lines` : 'Show all'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
