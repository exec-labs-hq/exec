import type { ButtonHTMLAttributes, Ref } from "react";
/**
 * Sizes: a 32 px text button or icon square for panel rows, a 24 px icon square for dense rows, and the
 * 28 px `bar` pair that fits the 32 px floating bar (see `CHROME_BAR`).
 */
const SIZES = {
  text: "h-8 px-2",
  icon: "size-8 px-0",
  compact: "size-6 px-0",
  barText: "h-7 px-2",
  barIcon: "size-7 px-0",
} as const;
/**
 * One class set per tone, so a tone never fights the hover colours of another: quiet is the resting
 * control, pressed marks an open panel, active marks the armed tool, primary is the one call to action.
 */
const TONES = {
  quiet: "text-muted-foreground interactive-surface hover:text-foreground",
  pressed: "bg-muted text-foreground",
  active: "bg-canvas-selection text-primary-foreground",
  primary: "bg-primary text-primary-foreground hover:bg-primary/90",
} as const;
/** React 19 passes `ref` as an ordinary prop; it is forwarded to the button by the spread. */
type ChromeButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  ref?: Ref<HTMLButtonElement>;
  size?: keyof typeof SIZES;
  tone?: keyof typeof TONES;
  tooltip?: string;
};
export function ChromeButton({
  className = "",
  size = "text",
  tone = "quiet",
  tooltip,
  title,
  children,
  ...props
}: ChromeButtonProps) {
  const resolvedTitle = tooltip ?? title;
  return (
    <button
      type="button"
      title={resolvedTitle}
      {...props}
      className={`inline-flex ${SIZES[size]} items-center justify-center gap-1.5 rounded-sm type-button transition-colors duration-(--duration-fast) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70 disabled:pointer-events-none disabled:opacity-40 ${TONES[tone]} ${className}`}
    >
      {children}
    </button>
  );
}
