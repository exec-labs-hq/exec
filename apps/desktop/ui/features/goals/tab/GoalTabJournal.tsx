import { Button } from '@astryxdesign/core/Button';
import { useGoalRunJournal } from '../runtime/useGoalRunJournal.js';

export function GoalTabJournal({ runId }: { runId: string | null }): React.JSX.Element | null {
  const { entries, status, hasMore, loadingMore, loadMore } = useGoalRunJournal(runId);
  if (!runId || (status === 'ready' && entries.length === 0)) return null;

  return (
    <section aria-label="Run journal" className="space-y-2">
      <div className="flex items-center justify-between px-0.5">
        <h2 className="text-[12px] font-semibold text-foreground tracking-tight">Activity Milestones</h2>
        <span className="font-mono type-micro text-muted-foreground">{entries.length} entries</span>
      </div>
      {status === 'loading' && <p className="text-[11.5px] text-muted-foreground">Loading journal...</p>}
      {entries.length > 0 && (
        <div className="overflow-hidden rounded-card border border-border/70 bg-card/60 shadow-sm divide-y divide-border/50">
          {entries.map((entry) => (
            <div key={`${entry.sequence}:${entry.kind}`} className="p-3">
              <div className="flex items-center gap-2 type-micro text-muted-foreground">
                <span className="font-mono font-medium text-foreground">#{String(entry.sequence).padStart(3, '0')}</span>
                <span className="rounded-sm border border-border/60 bg-muted/40 px-1.5 py-0.5 capitalize font-medium">{entry.kind}</span>
              </div>
              <p className="mt-1.5 whitespace-pre-wrap break-words text-[12px] leading-relaxed text-foreground select-text">{entry.body}</p>
            </div>
          ))}
        </div>
      )}
      {hasMore && (
        <div className="mt-2 flex justify-center">
          <Button
            label={loadingMore ? 'Loading journal' : 'Show more journal'}
            variant="secondary"
            size="sm"
            isLoading={loadingMore}
            isDisabled={loadingMore}
            onClick={() => void loadMore()}
          />
        </div>
      )}
    </section>
  );
}
