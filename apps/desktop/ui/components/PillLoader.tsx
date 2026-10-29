/**
 * The app icon's pill with two eyes, as a reusable loader.
 *
 * The eyes look around, blink, and wink (see `styles/pill-loader.css`). It is decorative:
 * the surrounding control owns the accessible label. It scales with `size`, the pill height
 * in px, and takes its colours from theme tokens, so it works in light and dark.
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
      className={`block shrink-0 ${className ?? ''}`.trim()}
    >
      <path className="fill-foreground" d="M12.5 0H17.4V25H12.5A12.5 12.5 0 0 1 12.5 0Z" />
      <path className="fill-primary" d="M17 0H21.5A12.5 12.5 0 0 1 21.5 25H17Z" />
      <g className="pill-loader-eyes fill-background">
        <rect className="pill-loader-eye pill-loader-eye-left" x="10" y="7.85" width="4" height="9.3" rx="2" />
        <rect className="pill-loader-eye pill-loader-eye-right" x="20" y="7.85" width="4" height="9.3" rx="2" />
      </g>
    </svg>
  );
}
