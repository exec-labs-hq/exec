import { vi } from 'vitest';

/**
 * Replaces ONLY startAgentTurn so a test can inject an arbitrary termination (including unsafe
 * vendor text) while the Canvas scope adapter still performs the real create, send and close.
 */
export interface InjectedTermination { kind: 'completed' | 'stopped' | 'failed' | 'uncontrolled'; message?: string }
export const turn: { termination: InjectedTermination; finalSentence: string } = {
  termination: { kind: 'completed' },
  finalSentence: 'I rebuilt the hero section',
};
export const startTurn = vi.fn();

export function armTurn(): void {
  turn.termination = { kind: 'completed' };
  startTurn.mockImplementation(async (
    scope: { create: (h: string, m: string | null) => Promise<{ binding: { sessionId: string } }>;
      send: (s: string, t: string) => Promise<unknown>; close: (s: string) => Promise<unknown> },
    harnessId: string, modelId: string,
  ) => {
    const ready = await scope.create(harnessId, modelId === 'default' ? null : modelId);
    await scope.send(ready.binding.sessionId, '');
    const termination = turn.termination;
    // An uncontrolled turn is one whose session could not be closed: the scope never acknowledged it.
    if (termination.kind !== 'uncontrolled') await scope.close(ready.binding.sessionId);
    return {
      settled: Promise.resolve(termination),
      isClosed: () => termination.kind !== 'uncontrolled',
      outputText: () => turn.finalSentence,
      respond: vi.fn(async () => undefined),
      stop: vi.fn(async () => undefined),
      release: vi.fn(),
    };
  });
}

export const conversationsModule = async () => ({
  ...(await vi.importActual<Record<string, unknown>>('../../../conversations/transcript/agent-turn/public.js')),
  startAgentTurn: startTurn,
});
