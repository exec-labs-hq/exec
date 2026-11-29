/** One thin bar that fills as the person moves through the steps, with the count beside it. */
export function OnboardingProgress({ index, total }: { index: number; total: number }): React.JSX.Element {
  return (
    <div className="flex items-center gap-2.5">
      <div
        role="progressbar"
        aria-label="Setup progress"
        aria-valuemin={1}
        aria-valuemax={total}
        aria-valuenow={index + 1}
        aria-valuetext={`Step ${index + 1} of ${total}`}
        className="h-0.5 flex-1 overflow-hidden rounded-pill bg-muted"
      >
        <div
          className="h-full origin-left rounded-pill bg-primary transition-transform duration-(--duration-medium) motion-reduce:transition-none"
          style={{ transform: `scaleX(${(index + 1) / total})` }}
        />
      </div>
      <span aria-hidden="true" className="type-micro tabular-nums text-muted-foreground">{index + 1} / {total}</span>
    </div>
  );
}
