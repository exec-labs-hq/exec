import { PasswordResponses } from 'pdfjs-dist';

export type PasswordOutcome = 'needed' | 'incorrect' | null;

export function passwordOutcome(error: unknown): PasswordOutcome {
  if (typeof error !== 'object' || error === null || (error as { name?: unknown }).name !== 'PasswordException') {
    return null;
  }
  return (error as { code?: unknown }).code === PasswordResponses.INCORRECT_PASSWORD
    ? 'incorrect'
    : 'needed';
}

export function isCorrupt(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { name?: unknown }).name === 'InvalidPDFException';
}
