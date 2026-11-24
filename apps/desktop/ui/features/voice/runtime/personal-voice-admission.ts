import type { SessionTargetRequest } from '../../conversations/session-target-public.js';
import { withBrief } from '../model/brief.js';
import { unreadyAgentSentence } from '../model/destination.js';
import type { AdmissionContext } from './voice-admission.js';
import { VoiceRefusal, type VoiceAdmission } from './voice-admission-contract.js';

export const BOT_UNAVAILABLE = 'That bot is unavailable. Choose another bot on the call.';
export const BOT_ENGINE_FIXED = 'That bot keeps its own agent and model. Create another bot to use a different agent.';
export const NO_BOT_CHOSEN = 'Choose a bot on the call first, or create one.';

/** Resume exactly the selected owned bot. A call never creates a bot. */
export async function admitPersonalVoiceRequest<Ready extends { binding: { sessionId: string } }>(
  context: AdmissionContext<Ready>, conversationId: string | null, text: string,
  displayName: (id: string) => string, note?: string,
): Promise<VoiceAdmission> {
  const { tasks, ready } = context;
  const assertCurrent = (): void => {
    if (context.isCurrent && !context.isCurrent()) throw new VoiceRefusal('This account is no longer active.');
  };
  assertCurrent();
  if (!conversationId) throw new VoiceRefusal(NO_BOT_CHOSEN);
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
  const request: SessionTargetRequest = { conversationId, ...owned.agent };
  assertCurrent();
  const prepared = tasks.ensurePersonal
    ? await tasks.ensurePersonal(request, crypto.randomUUID())
    : await tasks.ensure(request, false);
  assertCurrent();
  if (prepared.binding.sessionId !== conversationId) throw new VoiceRefusal(BOT_UNAVAILABLE);
  return { sessionId: prepared.binding.sessionId, submit: () => {
    assertCurrent();
    tasks.onAdmitted?.(prepared.binding.sessionId);
    return tasks.submit(withBrief(text, note), [], text, prepared);
  } };
}
