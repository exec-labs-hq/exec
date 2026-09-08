/**
 * Turning a PDF.js failure into something a person can act on.
 *
 * Separate from `pdf-runtime.ts` because that module imports the bundled worker
 * through a build-tool specific path, which cannot be loaded outside the
 * bundler. Error classification is pure logic and belongs where it can be tested
 * directly, rather than only through a rendered document.
 */
import { PasswordResponses } from 'pdfjs-dist';

/** Why a locked document was refused, or `null` if it was not a lock. */
export type PasswordOutcome = 'needed' | 'incorrect' | null;

/**
 * Whether a failure means the document is locked, and if so which kind.
 *
 * The two cases need different words. "This file is password protected" is an
 * explanation the first time and an insult the second time, when what the person
 * needs to hear is that the password they just typed was wrong.
 */
export function passwordOutcome(error: unknown): PasswordOutcome {
  if (
    typeof error !== 'object' ||
    error === null ||
    (error as { name?: unknown }).name !== 'PasswordException'
  ) {
    return null;
  }
  return (error as { code?: unknown }).code === PasswordResponses.INCORRECT_PASSWORD
    ? 'incorrect'
    : 'needed';
}

/** Whether a failure means the bytes are not a readable document. */
export function isCorrupt(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { name?: unknown }).name === 'InvalidPDFException'
  );
}
