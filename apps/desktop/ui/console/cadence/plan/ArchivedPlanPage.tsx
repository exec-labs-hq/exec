import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';
import { ArchiveGlyph } from '../../../shared/icons.js';
import { LoadingIndicator } from '../../../shared/LoadingIndicator.js';
import { MarkdownPreview } from '../../editor/MarkdownPreview.js';
import { PROSE_WIDTH } from '../../editor/canvas/index.js';
import { planKey as planKeyFor } from '../plan-identity.js';
import { usePlanDetail } from './usePlanDetail.js';

/** A preserved cloud snapshot whose repository is no longer available. */
export function ArchivedPlanPage({ planId }: { planId: string }): React.JSX.Element {
  const { detail, loadError, reload } = usePlanDetail(planId);

  if (loadError) {
    return (
      <div className="grid h-full place-items-center px-6 text-center">
        <div className="flex max-w-[320px] flex-col items-center gap-3">
          <p className="type-caption text-muted-foreground">{loadError}</p>
          <Button label="Try again" variant="secondary" size="sm" onClick={() => void reload()} />
        </div>
      </div>
    );
  }
  if (!detail) {
    return <div className="grid h-full place-items-center"><LoadingIndicator label="Loading archived plan" /></div>;
  }

  return (
    <main className="flex h-full min-h-0 flex-col bg-background">
      <header className="flex h-[52px] shrink-0 items-center justify-between gap-3 px-5">
        <p className="flex min-w-0 items-center gap-1.5 type-button text-muted-foreground">
          <span className="truncate">{detail.plan.repositoryName}</span>
          <span aria-hidden="true" className="opacity-50">/</span>
          <span className="shrink-0 type-mono text-foreground">{planKeyFor(planId)}</span>
        </p>
        <span className="inline-flex h-6 shrink-0 items-center gap-1.5 rounded-pill bg-muted px-2 type-micro text-muted-foreground">
          <Icon icon={ArchiveGlyph} size="xsm" color="inherit" />
          Archived
        </span>
      </header>

      <div role="status" className="flex shrink-0 items-start gap-2.5 border-y border-border bg-muted/40 px-5 py-3">
        <span className="mt-0.5 text-muted-foreground"><Icon icon={ArchiveGlyph} size="sm" color="inherit" /></span>
        <div>
          <p className="type-button text-foreground">Repository archived</p>
          <p className="mt-0.5 type-caption text-muted-foreground">
            This plan is preserved as read-only because its repository is no longer available.
          </p>
        </div>
      </div>

      {detail.confirmedPlanBody ? (
        <div className="min-h-0 flex-1 overflow-y-auto px-8 pb-12 pt-6">
          <div className="mx-auto w-full" style={{ maxWidth: PROSE_WIDTH }}>
            <MarkdownPreview content={detail.confirmedPlanBody} />
          </div>
        </div>
      ) : (
        <div className="grid min-h-0 flex-1 place-items-center px-6 text-center">
          <div className="flex max-w-[360px] flex-col items-center">
            <span className="text-muted-foreground"><Icon icon={ArchiveGlyph} size="lg" color="inherit" /></span>
            <h2 className="mt-3 type-heading text-foreground">No confirmed plan was preserved</h2>
            <p className="mt-1.5 type-caption text-muted-foreground">
              The repository was archived before this plan was confirmed.
            </p>
          </div>
        </div>
      )}
    </main>
  );
}
