import { harnessColorTokens } from '../model/report.js';

export function UsageDailyChartLegend({
  harnesses,
  selectedHarnessId,
  onSelectHarness,
}: {
  harnesses: readonly { id: string; name: string }[];
  selectedHarnessId: string | null;
  onSelectHarness: (harnessId: string | null) => void;
}): React.JSX.Element | null {
  if (harnesses.length <= 1) return null;
  return (
    <div className="mb-2.5 flex flex-wrap items-center gap-1.5" role="toolbar" aria-label="Filter coding harness">
      <button
        type="button"
        onClick={() => onSelectHarness(null)}
        className={`inline-flex items-center gap-1.5 rounded-compact-control px-2 py-0.5 type-micro transition-colors cursor-pointer ${
          selectedHarnessId === null
            ? 'bg-foreground text-background font-medium'
            : 'bg-muted/40 text-muted-foreground hover:bg-muted hover:text-foreground'
        }`}
      >
        All harnesses
      </button>
      {harnesses.map((harness) => {
        const colors = harnessColorTokens(harness.id);
        const isSelected = selectedHarnessId === harness.id;
        return (
          <button
            key={harness.id}
            type="button"
            onClick={() => onSelectHarness(isSelected ? null : harness.id)}
            className={`inline-flex items-center gap-1.5 rounded-compact-control px-2 py-0.5 type-micro transition-colors cursor-pointer ${
              isSelected
                ? `${colors.bg} text-white font-medium`
                : 'bg-muted/40 text-muted-foreground hover:bg-muted hover:text-foreground'
            }`}
          >
            <span className={`h-1.5 w-1.5 rounded-full ${colors.dot}`} />
            <span>{harness.name}</span>
          </button>
        );
      })}
    </div>
  );
}
