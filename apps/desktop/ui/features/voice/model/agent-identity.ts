/**
 * Who does the work, as the pill's coding-agent icon and tooltip need it. Built only from the agent the
 * call actually resolved: unknown or unavailable agents have no identity and show nothing.
 */
export interface PillAgent {
  harnessId: string;
  harnessName: string;
  modelId?: string;
  modelName?: string;
}

const MAX_TEXT = 80;
/** Drops every Unicode control character (category Cc), exactly what native `char::is_control` refuses. */
const clip = (text: string): string => [...text].filter((c) => !/\p{Cc}/u.test(c)).slice(0, MAX_TEXT).join('').trim();

/** The payload identity for a resolved agent, or `undefined` when there is none to honestly show. */
export function pillAgent(
  agent: { harnessId: string; modelId: string | null } | null,
  harnessName: string | null,
  modelName: string | null,
): PillAgent | undefined {
  if (agent === null) return undefined;
  const id = clip(agent.harnessId);
  if (id === '') return undefined;
  const modelId = agent.modelId === null ? '' : clip(agent.modelId);
  return {
    harnessId: id,
    harnessName: clip(harnessName ?? '') || id,
    ...(modelId === '' ? {} : { modelId, modelName: clip(modelName ?? '') || modelId }),
  };
}

/** `Codex, GPT-5` for the tooltip and the accessible name. */
export const agentTitle = (agent: PillAgent): string =>
  agent.modelName ? `${agent.harnessName}, ${agent.modelName}` : agent.harnessName;
