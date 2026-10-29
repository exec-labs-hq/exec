import { PillLoader } from './PillLoader.js';

/**
 * A pane-level wait: the pill above one caption line, centred in whatever the caller gives it.
 *
 * Use it only where the loader is the sole content of a large empty region. Anywhere a control,
 * a row or a button needs a busy state, keep `LoadingIndicator`. The caller owns the centring
 * and the request; this owns only the visual and the polite status announcement.
 */
export function PillLoaderStatus({ label, size = 28 }: {
  /** What is being waited on. It is both the visible caption and the announced status. */
  label: string;
  /** Pill height in px; the caption stays at the shared caption size. */
  size?: number;
}): React.JSX.Element {
  return (
    <div role="status" className="flex flex-col items-center gap-3 text-center">
      <PillLoader size={size} />
      <span className="type-caption text-muted-foreground">{label}</span>
    </div>
  );
}
