import type { HarnessModel } from '../../../../../../packages/core/src/harness-host/protocol.js';
import type { AvailableHarness } from '../../../entities/harness/model/inventory.js';
import { rememberHarnessModels, rememberedHarnessModels } from '../../conversations/harness-catalog-public.js';
import { currentModelEffort, modelEffortLabel } from '../../conversations/model-effort-public.js';
import type { VoiceModelInfo } from '../model/voice-effort.js';
import { matchVoiceAgent, voiceAgentOptions } from '../model/voice-agent-options.js';
import type { VoiceToolContext } from '../model/voice-tool-context.js';
import { hasModelCatalog } from './useHarnessModels.js';

/** Give up on a slow catalog read so the spoken request is answered rather than left hanging. */
const LOAD_TIMEOUT_MS = 8_000;

/** The models an agent offers, as the Composer sees them: its remembered catalog, else the inventory's own list. */
export function knownModels(item: AvailableHarness | undefined): readonly HarnessModel[] {
  if (!item) return [];
  const remembered = rememberedHarnessModels(item.harnessId);
  return remembered.length > 0 ? remembered : item.models;
}

export function toVoiceModel(model: HarnessModel): VoiceModelInfo {
  return {
    id: model.id,
    name: model.displayName || model.id,
    isDefault: model.isDefault === true,
    efforts: (model.efforts ?? []).map((rung) => ({ id: rung.id, name: modelEffortLabel(rung.id) })),
    defaultEffort: model.defaultEffort ?? null,
    effort: currentModelEffort(model),
  };
}

/** Read an agent's catalog once, if nobody has yet, and remember it for every prompt surface. Never throws. */
export async function ensureCatalog(
  item: AvailableHarness | undefined,
  load: (harnessId: string) => Promise<readonly HarnessModel[]>,
): Promise<void> {
  if (!item || !hasModelCatalog(item) || knownModels(item).length > 0) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), LOAD_TIMEOUT_MS); });
  try {
    rememberHarnessModels(item.harnessId, await Promise.race([load(item.harnessId), timeout]));
  } catch {
    // The tool answers with what it knows, which says the levels are not known yet.
  } finally {
    clearTimeout(timer);
  }
}

/** The agent whose catalog a spoken model or effort choice needs, when it is not known yet. */
export function catalogTarget(name: string, args: Record<string, unknown>, context: VoiceToolContext): string | null {
  const wants = (key: string): boolean => typeof args[key] === 'string' && args[key].trim() !== '';
  if (name === 'choose_agent' ? !wants('model') && !wants('effort') : name !== 'list_options') return null;
  if (name === 'choose_agent' && wants('agent')) {
    const match = matchVoiceAgent(String(args.agent), voiceAgentOptions(context));
    return match.kind === 'one' ? match.item.harnessId : null;
  }
  return (context.agentPick ?? context.effective ?? null)?.harnessId ?? null;
}
