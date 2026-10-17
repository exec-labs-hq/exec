import { createOwnedDirectory, isOwnedDirectory, removeOwnedDirectory } from '../scripts/lib/owned-directory.mjs';

/** Each Playwright run owns a distinct bundle and can never retire another run's files. */
export const prepareOwnedStaging = createOwnedDirectory;
export const isOwnedStaging = isOwnedDirectory;
export const removeOwnedStaging = removeOwnedDirectory;
