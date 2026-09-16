import { invokeFinite } from './client.js';
import { isBrowserPreview, mockCommand } from './runtime.js';

/** Native acknowledgement for commands that may be accepted or coalesced. */
export type CommandAcceptance = 'accepted' | 'coalesced' | 'rejected';

/** Send a bounded command and reject an explicit native refusal. */
export const invokeAcceptedCommand = async (
  command: string,
  args?: Record<string, unknown>,
): Promise<void> => {
  if (isBrowserPreview) return mockCommand(command, args);
  const acceptance = await invokeFinite<CommandAcceptance>(command, args);
  if (acceptance === 'rejected') {
    throw new Error('Exec couldn’t complete that action. Try again.');
  }
};
