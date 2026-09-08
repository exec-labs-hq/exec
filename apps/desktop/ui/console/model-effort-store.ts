/**
 * The effort a person has set for each model, shared by every prompt box.
 *
 * There is one prompt box conceptually and three places it appears - Home, the
 * workspace, and the plan editor - so the effort set on a model in one of them
 * has to be the effort the others show. Per-composer state would let the same
 * model sit on `high` in the workspace and `medium` on Home, and neither screen
 * would be wrong about anything except each other.
 *
 * Keyed by model, not by agent or surface, because effort is a property of the
 * model: the same model reached through two agents has one dial.
 *
 * Values are opaque vendor strings. Nothing here knows what a rung means, only
 * that a model advertised it - so a rung a vendor ships tomorrow survives a
 * restart without a change to this file.
 *
 * This is a preference, not state. It lives in `localStorage`, every failure is
 * swallowed, and losing it costs one click - a private-mode restriction or a
 * full quota both degrade to first-run behaviour, which is each model's own
 * declared default.
 */
import { useCallback, useSyncExternalStore } from 'react';

import type {
  HarnessModel,
  HarnessModelEffort,
} from '../../../../packages/core/src/harness-host/protocol.js';
import { resolveModelEffort } from './model-effort.js';

const STORAGE_KEY = 'exec.modelEffort';
/** A vendor id, bounded. The same bound the Rust send boundary enforces. */
const MAX_EFFORT_LENGTH = 64;

const listeners = new Set<() => void>();
let chosen: Readonly<Record<string, string>> = read();

function read(): Readonly<Record<string, string>> {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === null) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return {};
    const valid: Record<string, string> = {};
    for (const [modelId, effort] of Object.entries(parsed as Record<string, unknown>)) {
      // Stored text is never evidence of anything. It is only ever used after
      // the model itself confirms the rung is one it offers.
      if (typeof effort === 'string' && effort !== '' && effort.length <= MAX_EFFORT_LENGTH) {
        valid[modelId] = effort;
      }
    }
    return valid;
  } catch {
    return {};
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Set the effort for one model, everywhere, now. */
export function setModelEffort(modelId: string, effort: string): void {
  chosen = { ...chosen, [modelId]: effort };
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(chosen));
  } catch {
    // A preference that cannot be saved still applies for this session.
  }
  for (const listener of listeners) listener();
}

/**
 * The ladder and the rung in force for one model.
 *
 * The rung is always resolved against the model's reported ladder rather than
 * read straight out of storage: a model with no stored choice opens on its own
 * declared default, and a stored rung the model no longer offers is not treated
 * as a rung.
 */
export function useModelEffort(model: HarnessModel | null): {
  efforts: readonly HarnessModelEffort[];
  effort: string | null;
  setEffort: (effort: string) => void;
} {
  const store = useSyncExternalStore(subscribe, () => chosen, () => chosen);
  const { efforts, effort } = resolveModelEffort(store, model);
  const modelId = model?.id ?? null;
  const setEffort = useCallback((next: string) => {
    if (modelId) setModelEffort(modelId, next);
  }, [modelId]);
  return { efforts, effort, setEffort };
}
