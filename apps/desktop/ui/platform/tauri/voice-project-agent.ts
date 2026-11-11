import { invokeFinite } from './client.js';
import { isBrowserPreview } from './runtime.js';

/** The agent a person chose to answer spoken work in one project. A preference, not proof it is ready. */
export interface ProjectVoiceAgent {
  repositoryId: string;
  harnessId: string;
  modelId: string | null;
  updatedAtMs: number;
}

/** The saved choice for a project, or `null` when none was made. */
export const voiceProjectAgentGet = (repositoryId: string): Promise<ProjectVoiceAgent | null> =>
  isBrowserPreview
    ? Promise.resolve(null)
    : invokeFinite<ProjectVoiceAgent | null>('voice_project_agent_get', { repository_id: repositoryId });

/** Remember the agent, and optionally its model, for a project. */
export const voiceProjectAgentSet = (
  repositoryId: string,
  harnessId: string,
  modelId: string | null,
): Promise<ProjectVoiceAgent> =>
  invokeFinite<ProjectVoiceAgent>('voice_project_agent_set', {
    repository_id: repositoryId,
    harness_id: harnessId,
    model_id: modelId,
  });

/** Forget the saved choice. */
export const voiceProjectAgentClear = (repositoryId: string): Promise<void> =>
  invokeFinite<void>('voice_project_agent_clear', { repository_id: repositoryId });
