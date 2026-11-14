/** A tool result can trigger speech before PCM arrives, so reserve its response before continuation. */
import type { LiveSession } from './LiveSession.js';
import type { Playback } from './Playback.js';
import type { ToolVoice } from './ToolCalls.js';

export function delegateVoice(session: LiveSession, playback: Pick<Playback, 'expectVoice'>): ToolVoice {
  return {
    sendToolOutput: (callId, output) => session.sendToolOutput(callId, output),
    continueDelegate: () => {
      playback.expectVoice();
      session.continueDelegate();
    },
  };
}
