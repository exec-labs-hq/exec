import { loopCreate } from '../api.js';
import { loopRunStart } from '../api/run-page.js';
import { buildVoiceLoopDefinition, type VoiceLoopScheduleArgs } from '../model/voice-loop-schedule.js';

export interface CreateLoopFromVoiceInput extends VoiceLoopScheduleArgs {
  projectName: string;
  agentName: string;
  runNow?: boolean;
  /** Deterministic key derived from the voice tool call, so a retry cannot start a second Run. */
  requestId?: string;
}

export async function createLoopFromVoice(
  input: CreateLoopFromVoiceInput,
): Promise<Record<string, unknown>> {
  const built = buildVoiceLoopDefinition(input);
  if (!built.ok) return { ok: false, error: built.error };

  try {
    const created = await loopCreate(built.definition);
    let startedNow = false;
    let startNote: string | undefined;
    if (input.runNow && created?.id) {
      try {
        const receipt = await loopRunStart(created.id, input.requestId ?? crypto.randomUUID());
        startedNow = receipt.admitted;
        if (!receipt.admitted) {
          startNote = 'The Loop was created, though an immediate Run could not start right now.';
        }
      } catch {
        startNote = 'The Loop was created, though an immediate Run could not start right now.';
      }
    }
    return {
      ok: true,
      ...(created?.id ? { loopId: created.id } : {}),
      loopName: built.definition.name,
      project: input.projectName,
      agent: input.agentName,
      model: input.modelId ?? 'default',
      schedule: built.scheduleText,
      timeLimitMinutes: built.timeLimitMinutes,
      startedNow,
      ...(startNote ? { note: startNote } : {}),
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error && error.message
        ? error.message
        : "Couldn't create the Loop right now. Try again.",
    };
  }
}
