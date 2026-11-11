/**
 * The app icon's pill with Baymax eyes, as a reusable loader.
 *
 * The eyes look around, blink, and wink while the head tilts (see `styles/pill-loader.css`).
 * It is decorative: the surrounding control owns the accessible label. It scales with `size`,
 * the pill height in px, and takes its colours from theme tokens, so it works in light and dark.
 */
export function PillLoader({ size = 18, className }: {
  size?: number;
  className?: string;
}): React.JSX.Element {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 34 25"
      width={Math.round((size * 34) / 25)}
      height={size}
      className={`block shrink-0 overflow-visible ${className ?? ''}`.trim()}
    >
      <g className="pill-loader-head">
        <rect className="fill-foreground" width="34" height="25" rx="12.5" />
        <g className="pill-loader-eyes fill-background stroke-background">
          <line x1="10" y1="12.5" x2="24" y2="12.5" strokeWidth="1.6" strokeLinecap="round" />
          <circle className="pill-loader-eye pill-loader-eye-left" cx="10" cy="12.5" r="3" stroke="none" />
          <circle className="pill-loader-eye pill-loader-eye-right" cx="24" cy="12.5" r="3" stroke="none" />
        </g>
      </g>
    </svg>
  );
}
