/**
 * The agents and models the pill offers for spoken work, and how a pick becomes an agent choice again.
 *
 * Why: like the places list, the pill only draws what it is sent, so the Console decides what is
 * offered and turns the answer back into an agent and model. Offered: every ready agent, and the
 * current agent's own models, each with its effort ladder, exactly as the prompt box lists them. When
 * no model is named the agent's default is the current one (else its first, as the Composer shows), so
 * something is always checked. Pure data in and out so every rule is tested without a screen.
 */

import type { HarnessModel } from '../../../../../../packages/core/src/harness-host/protocol.js';
import type { CompanionChoice, CompanionModel } from '../../../platform/tauri/companion.js';
import type { AgentChoice } from './destination.js';
import { MAX_TEXT_CHARS, plain } from './place-choices.js';

/** The shell accepts at most this many models (`companion::models::MAX_MODELS`) and rungs per model. */
export const MAX_MODELS = 96;
export const MAX_EFFORTS = 8;
/** Agent payloads retain their original cap, independent of the expanded destination list. */
const MAX_AGENTS = 32;

const valid = (id: string): boolean => id.length > 0 && [...id].length <= MAX_TEXT_CHARS && !/\p{Cc}/u.test(id);

/** The model doing the work: the one named, else the agent's own default, else its first. Null with no catalog. */
export function currentModelId(models: readonly HarnessModel[], agent: AgentChoice | null): string | null {
  if (agent === null) return null;
  const named = agent.modelId === null ? undefined : models.find((model) => model.id === agent.modelId);
  return (named ?? models.find((model) => model.isDefault) ?? models[0])?.id ?? null;
}

/** The ready agents the shell will accept, in inventory order. The current one is never cut by the limit. */
export function agentChoices(
  agents: readonly { harnessId: string; name: string }[],
  current: string | null,
): CompanionChoice[] {
  const seen = new Set<string>();
  const all: CompanionChoice[] = [];
  for (const agent of agents) {
    const name = plain(agent.name) ?? plain(agent.harnessId);
    if (name === null || !valid(agent.harnessId) || seen.has(agent.harnessId)) continue;
    seen.add(agent.harnessId);
    all.push({ id: agent.harnessId, name });
  }
  return keepCurrent(all, current, MAX_AGENTS);
}

/** The current agent's models the shell will accept, with the rungs of each. The current model is never cut by the limit. */
export function modelChoices(
  models: readonly HarnessModel[],
  currentId: string | null,
  effortName: (effortId: string) => string,
): CompanionModel[] {
  const seen = new Set<string>();
  const all: CompanionModel[] = [];
  for (const model of models) {
    const name = plain(model.displayName) ?? plain(model.id);
    if (name === null || !valid(model.id) || seen.has(model.id)) continue;
    seen.add(model.id);
    const efforts = (model.efforts ?? [])
      .filter((rung) => valid(rung.id))
      .slice(0, MAX_EFFORTS)
      .map((rung) => ({ id: rung.id, name: plain(effortName(rung.id)) ?? rung.id }));
    all.push({
      id: model.id,
      name,
      ...(model.isDefault ? { isDefault: true } : {}),
      ...(efforts.length > 0 ? { efforts } : {}),
    });
  }
  return keepCurrent(all, currentId, MAX_MODELS);
}

/** The first `limit`, except that the current one takes the last seat if it would have been left out. */
export function keepCurrent<T extends { id: string }>(all: T[], currentId: string | null, limit: number): T[] {
  const kept = all.slice(0, limit);
  const missing = currentId === null || kept.some((entry) => entry.id === currentId)
    ? undefined
    : all.find((entry) => entry.id === currentId);
  return missing ? [...kept.slice(0, limit - 1), missing] : kept;
}
