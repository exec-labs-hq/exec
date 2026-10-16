import { useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { ArtifactsGlyph } from '../../../../components/icons/index.js';
import type { TurnArtifact } from '../model/turn-artifacts.js';
import { useTurnArtifactsPort } from '../runtime/turn-artifacts-context.js';
import { useTurnArtifacts } from '../runtime/useTurnArtifacts.js';

export interface TurnArtifactCardsProps {
  readonly since: number | null;
  readonly artifactIds?: readonly string[];
}

/**
 * The artifacts the agent wrote during a turn, shown at the end of its answer as compact
 * file cards. Nothing renders without an app-supplied port or when nothing was written.
 */
export function TurnArtifactCards({ since, artifactIds }: TurnArtifactCardsProps): React.JSX.Element | null {
  const port = useTurnArtifactsPort();
  const { artifacts, refresh } = useTurnArtifacts(port, since, artifactIds);
  const [notice, setNotice] = useState<{ id: string; text: string } | null>(null);
  if (!port || artifacts.length === 0) return null;

  const run = async (artifact: TurnArtifact, work: () => Promise<string | undefined>, failure: string) => {
    setNotice(null);
    try {
      const text = await work();
      if (text) setNotice({ id: artifact.artifactId, text });
    } catch {
      setNotice({ id: artifact.artifactId, text: failure });
    }
  };

  return (
    <div className="flex w-full min-w-0 flex-wrap gap-2.5">
      {artifacts.map((artifact) => (
        <section
          key={artifact.artifactId}
          aria-label={`Artifact ${artifact.title}`}
          className="flex min-h-[124px] w-64 min-w-0 max-w-full flex-col justify-between gap-3 rounded-card border border-border bg-card p-3.5"
        >
          <div className="flex min-w-0 flex-col gap-2">
            <span aria-hidden="true" className="flex size-8 shrink-0 items-center justify-center rounded-sm bg-muted text-foreground/80">
              <Icon icon={ArtifactsGlyph} size="sm" color="inherit" />
            </span>
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="truncate type-caption font-medium text-foreground">{artifact.title}</span>
              <span className="type-hint normal-case tracking-normal text-muted-foreground">
                {artifact.draft ? 'Draft - not in your project yet' : 'Saved to your project'}
              </span>
            </span>
          </div>
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center gap-1.5">
              {artifact.draft && (
                <button
                  type="button"
                  onClick={() => void run(artifact, async () => {
                    const outcome = await port.save(artifact);
                    if (outcome === 'saved') refresh();
                    return outcome === 'needs-name' ? 'Name it in the artifact tab to save.' : undefined;
                  }, 'Could not save this artifact. Try again.')}
                  className="inline-flex h-6 items-center justify-center rounded-sm border border-border/80 bg-transparent px-2 text-[11px] font-medium text-muted-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface hover:border-border hover:bg-muted/50 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/70"
                >
                  Save
                </button>
              )}
              <button
                type="button"
                onClick={() => void run(artifact, async () => { await port.open(artifact); return undefined; }, 'Could not open this artifact. Try again.')}
                className="inline-flex h-6 items-center justify-center rounded-sm border border-border bg-muted/70 px-2.5 text-[11px] font-medium text-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/70"
              >
                Open
              </button>
            </div>
            {notice?.id === artifact.artifactId && (
              <p role="status" className="type-hint normal-case tracking-normal text-muted-foreground">{notice.text}</p>
            )}
          </div>
        </section>
      ))}
    </div>
  );
}
