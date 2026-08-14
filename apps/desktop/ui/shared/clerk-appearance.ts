/**
 * One appearance contract for every Clerk-rendered surface.
 *
 * Clerk owns the account UI, so the only lever we have over how it looks is its
 * appearance API. Two rules make that lever safe:
 *
 * 1. Only documented `variables` are set. Element class overrides pin Clerk's
 *    internal DOM, and the descriptors are shared between components: the
 *    overrides that once tightened the sidebar popover also applied inside the
 *    account modal, which is why that modal rendered cramped and undersized.
 * 2. Colours are read from the live CSS custom properties rather than restated
 *    here, so `styles/index.css` stays the single source of design values and a
 *    theme switch is reflected the next time the surface opens.
 *
 * Clerk's own defaults are 13px type on a 16px spacing unit. Exec asks for a
 * slightly larger base so the modal reads as a first-class window rather than a
 * shrunken widget, and leaves the rest of Clerk's internal scale untouched.
 */

/** Exec token to Clerk variable, by name. Both sides are documented vocabulary. */
const COLOR_MAP: ReadonlyArray<readonly [clerkVariable: string, execToken: string]> = [
  ['colorBackground', '--card'],
  ['colorForeground', '--foreground'],
  ['colorMuted', '--muted'],
  ['colorMutedForeground', '--muted-foreground'],
  ['colorBorder', '--border'],
  ['colorInput', '--background'],
  ['colorInputForeground', '--foreground'],
  ['colorPrimary', '--primary'],
  ['colorPrimaryForeground', '--primary-foreground'],
  ['colorRing', '--ring'],
  ['colorDanger', '--danger'],
  ['colorSuccess', '--success'],
  ['colorWarning', '--warning'],
];

/** Type and rhythm. Clerk multiplies its whole scale from these two values. */
const BASE_FONT_SIZE = '13.5px';
const BASE_SPACING = '1.05rem';

function readToken(styles: CSSStyleDeclaration, token: string): string | undefined {
  const value = styles.getPropertyValue(token).trim();
  return value === '' ? undefined : value;
}

/**
 * Build the appearance to hand to `openUserProfile` and friends.
 *
 * Called at open time, not module load: the theme can change while the window
 * stays open, and a stale palette would show the previous theme's surface.
 */
export function execClerkAppearance(): Record<string, unknown> {
  const variables: Record<string, string> = {
    fontSize: BASE_FONT_SIZE,
    spacing: BASE_SPACING,
  };

  if (typeof document !== 'undefined') {
    const styles = getComputedStyle(document.documentElement);
    const radius = readToken(styles, '--radius-small');
    if (radius) variables.borderRadius = radius;
    for (const [clerkVariable, execToken] of COLOR_MAP) {
      const value = readToken(styles, execToken);
      if (value) variables[clerkVariable] = value;
    }
  }

  return { variables };
}
