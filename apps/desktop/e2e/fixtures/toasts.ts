import type { Locator, Page } from '@playwright/test';

/**
 * Errors are Toast-only (docs/architecture/error-ux.md). Astryx also mirrors each toast into a
 * visually hidden live region and the toast dismiss button repeats its text in an aria-label, so a
 * page-wide role/text query matches several nodes. Scope toast assertions to the Notifications region.
 */
export function toasts(page: Page): Locator {
  return page.getByRole('region', { name: 'Notifications' });
}
