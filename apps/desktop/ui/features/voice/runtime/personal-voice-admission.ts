import type { SessionTargetRequest } from '../../conversations/session-target-public.js';
import { withBrief } from '../model/brief.js';
import { NO_AGENT_READY, resolveProjectAgent, unreadyAgentSentence } from '../model/destination.js';
import type { AdmissionContext } from './voice-admission.js';
import { VoiceRefusal, type VoiceAdmission } from './voice-admission-contract.js';

export const BOT_UNAVAILABLE = 'That bot is unavailable. Choose another bot or New bot on the call.';
export const BOT_ENGINE_FIXED = 'That bot keeps its own agent and model. Choose New bot to use another agent.';

/** Resume exactly the selected owned bot, or create under the captured New bot selection UUID. */
export async function admitPersonalVoiceRequest<Ready extends { binding: { sessionId: string } }>(
  context: AdmissionContext<Ready>, conversationId: string | null, text: string,
  displayName: (id: string) => string, note?: string,
): Promise<VoiceAdmission> {
  const { tasks, ready, last } = context;
  const assertCurrent = (): void => {
    if (context.isCurrent && !context.isCurrent()) throw new VoiceRefusal('This account is no longer active.');
  };
  assertCurrent();
  let scopeId = tasks.scopeId;
  let request: SessionTargetRequest;
  if (conversationId) {
    if (!tasks.resolvePersonal || !tasks.ensurePersonal) throw new VoiceRefusal(BOT_UNAVAILABLE);
    const owned = await tasks.resolvePersonal(conversationId).catch(() => {
      assertCurrent();
      throw new VoiceRefusal(BOT_UNAVAILABLE);
    });
    assertCurrent();
    if (owned.conversationId !== conversationId) throw new VoiceRefusal(BOT_UNAVAILABLE);
    if (tasks.pick && (tasks.pick.kind === 'terminal' || tasks.pick.harnessId !== owned.agent.harnessId
      || (tasks.pick.modelId !== null && tasks.pick.modelId !== owned.agent.modelId))) throw new VoiceRefusal(BOT_ENGINE_FIXED);
    const available = ready.find(agent => agent.harnessId === owned.agent.harnessId);
    if (!available) throw new VoiceRefusal(unreadyAgentSentence(displayName(owned.agent.harnessId)));
    if (owned.agent.modelId !== null && available.models.length > 0 && !available.models.includes(owned.agent.modelId)) {
      throw new VoiceRefusal('That bot\'s model is unavailable. Open the bot to choose how to continue.');
    }
    scopeId = owned.scopeId;
    request = { conversationId, ...owned.agent };
  } else {
    if (scopeId === null) throw new VoiceRefusal('Bots are still loading. Try again in a moment.');
    const resolution = resolveProjectAgent({ pick: tasks.pick ?? tasks.homeAgent, openChat: null, saved: null, last, ready });
    if (resolution.kind !== 'agent') throw new VoiceRefusal(resolution.kind === 'unready'
      ? unreadyAgentSentence(displayName(resolution.harnessId)) : NO_AGENT_READY);
    const pinned = tasks.pinNewAgent?.(resolution.agent) ?? resolution.agent;
    const available = ready.find(agent => agent.harnessId === pinned.harnessId);
    if (!available) throw new VoiceRefusal(unreadyAgentSentence(displayName(pinned.harnessId)));
    if (pinned.modelId !== null && available.models.length > 0 && !available.models.includes(pinned.modelId)) {
      throw new VoiceRefusal('The selected model is unavailable. Choose a model on the call.');
    }
    request = { conversationId: null, ...pinned };
  }
  assertCurrent();
  const prepared = tasks.ensurePersonal
    ? await tasks.ensurePersonal(scopeId, request, tasks.creationRequestId ?? crypto.randomUUID(), crypto.randomUUID())
    : await tasks.ensure(scopeId, request, false);
  assertCurrent();
  if (conversationId && prepared.binding.sessionId !== conversationId) throw new VoiceRefusal(BOT_UNAVAILABLE);
  return { sessionId: prepared.binding.sessionId, submit: () => {
    assertCurrent();
    tasks.onAdmitted?.(prepared.binding.sessionId);
    return tasks.submit(withBrief(text, note), [], text, prepared);
  } };
}
