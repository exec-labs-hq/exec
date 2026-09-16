import type { Role } from '../../../orchestration/public.js';

export const ON_OFF = [
  { value: 'off', label: 'Off' },
  { value: 'on', label: 'On' },
] as const;

export const INTENT_OPTIONS = [
  { value: 'read', label: 'Reads and reviews' },
  { value: 'write', label: 'Changes files' },
] as const;

export const DRAFT_ROLE_ID = '__draft__';

export interface AvailableAgent {
  harnessId: string;
  displayName: string;
}

export function sortRoles(a: Role, b: Role): number {
  if (a.builtIn !== b.builtIn) return a.builtIn ? -1 : 1;
  return a.name.localeCompare(b.name);
}

export function roleErrorMessage(error: unknown, fallback: string): string {
  if (error && typeof error === 'object' && 'message' in error) {
    const message = String((error as { message: unknown }).message);
    if (message) return message;
  }
  return fallback;
}
