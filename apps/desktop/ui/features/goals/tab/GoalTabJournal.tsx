import { Button } from '@astryxdesign/core/Button';
import { useGoalRunJournal } from '../runtime/useGoalRunJournal.js';

export function GoalTabJournal({ runId }: { runId: string | null }): React.JSX.Element | null {
  const { entries, status, hasMore, loadingMore, loadMore } = useGoalRunJournal(runId);
  if (!runId) return null;
  return (
    <section aria-label="Run journal" className="border-t border-border pt-3">
      <h2 className="text-[12.5px] font-medium text-foreground">Journal</h2>
      {status === 'loading' && <p className="mt-2 text-[11.5px] text-muted-foreground">Loading journal.</p>}
      {status === 'error' && <p className="mt-2 text-[11.5px] text-muted-foreground">Journal entries are unavailable right now.</p>}
      {status === 'ready' && entries.length === 0 && <p className="mt-2 text-[11.5px] text-muted-foreground">No journal entries yet.</p>}
      {entries.length > 0 && (
        <ol className="mt-2 border-y border-border">
          {entries.map((entry) => (
            <li key={`${entry.sequence}:${entry.kind}`} className="border-b border-border px-3 py-2 last:border-b-0">
              <div className="flex items-center gap-2 type-micro text-muted-foreground">
                <span className="font-mono">{String(entry.sequence).padStart(4, '0')}</span>
                <span>{entry.kind}</span>
              </div>
              <pre className="mt-1 whitespace-pre-wrap break-words font-sans text-[11.5px] leading-5 text-foreground">{entry.body}</pre>
            </li>
          ))}
        </ol>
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
