/**
 * Which mounted pane owns each native browser page.
 *
 * Native pages are keyed by tab label, and creating one for a label that
 * already has a page adopts it. A pane that goes away must therefore never
 * hide or release by label on its own: a newer pane for the same label (a
 * remount, a quick switch back, React's development double mount) may already
 * have adopted the page. Only the latest claim may let the page go, and it
 * does so a task later, after any remount in the same commit has claimed it.
 */

const owners = new Map<string, symbol>();

export type PageClaim = symbol;

/** Record a pane as the owner of `label`'s page, replacing any earlier one. */
export function claimNativePage(label: string): PageClaim {
  const claim = Symbol(label);
  owners.set(label, claim);
  return claim;
}

/** Whether `claim` is still the pane that owns `label`'s page. */
export function ownsNativePage(label: string, claim: PageClaim): boolean {
  return owners.get(label) === claim;
}

/** The claim currently owning `label`'s page, if any. Compare it by identity, never inspect it. */
export function currentNativePageClaim(label: string): PageClaim | undefined {
  return owners.get(label);
}

/** Whether no pane owns `label`'s page, so a late page has nobody to show it. */
export function isNativePageUnowned(label: string): boolean {
  return !owners.has(label);
}

/**
 * Give up `claim`. When no newer pane claims `label` before the next task,
 * `letGo` hides or releases the page.
 */
export function relinquishNativePage(label: string, claim: PageClaim, letGo: () => void): void {
  setTimeout(() => {
    if (owners.get(label) !== claim) return;
    owners.delete(label);
    letGo();
  }, 0);
}
