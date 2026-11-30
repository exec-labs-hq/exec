import { invokeFinite } from '../client.js';
import { isBrowserPreview } from '../runtime.js';

/** The text of a folder's `AGENTS.md` without Exec's own block. `exists` is false until the first save. */
export interface AgentInstructions {
  content: string;
  exists: boolean;
  sha256: string | null;
}

/** One saved canvas or video inside the thread's folder. Native checks it; the renderer never sends a path. */
export interface StudioInstructionsScope {
  surface: 'canvas' | 'editor';
  slug: string;
}

/** The thread names the folder: a project's worktree or a bot's own folder. A path is never sent. */
export const readAgentInstructions = (threadId: string, scope?: StudioInstructionsScope): Promise<AgentInstructions> =>
  isBrowserPreview
    ? Promise.resolve({ content: '', exists: false, sha256: null })
    : invokeFinite<AgentInstructions>('read_agent_instructions', { thread_id: threadId, scope });

/** Writes `AGENTS.md` and, for project instructions, keeps `CLAUDE.md` importing it. */
export const saveAgentInstructions = (
  threadId: string,
  content: string,
  expectedSha256: string | null,
  scope?: StudioInstructionsScope,
): Promise<AgentInstructions> => {
  const trimmed = content.trim();
  return isBrowserPreview
    ? Promise.resolve({
        content: trimmed,
        exists: trimmed.length > 0,
        sha256: trimmed.length > 0 ? 'preview' : null,
      })
    : invokeFinite<AgentInstructions>('save_agent_instructions', {
        thread_id: threadId,
        content: trimmed,
        expected_sha256: expectedSha256,
        scope,
      });
};
