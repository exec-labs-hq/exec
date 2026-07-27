/**
 * usePerms — mirror the macOS permission snapshot into React.
 * Why: onboarding's permission ladder and the console's perms page both re-render
 * whenever a grant flips; this is the one hook they share.
 * How it fits: core perms watcher → perms:changed → useCoreEvent → setState.
 */
import { useState } from 'react';
import type { PermsChangedPayload } from '../events.js';
import { useCoreEvent } from './use-core-event.js';

/** Latest permission grants, or null before the first perms:changed arrives.
 * Remember the payload's own tri-state: a `null` field inside it means
 * "unobservable yet" and renders as pending, never as denied (events.ts). */
export function usePerms(): PermsChangedPayload | null {
  const [perms, setPerms] = useState<PermsChangedPayload | null>(null);
  useCoreEvent('perms:changed', setPerms);
  return perms;
}
