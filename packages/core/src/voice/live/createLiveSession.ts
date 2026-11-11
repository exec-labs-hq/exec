import { LIVE_INSTRUCTIONS } from './instructions.js';
import { LiveSession } from './LiveSession.js';
import { LIVE_TOOLS } from './tools.js';
import type { LiveVoiceInputDeps } from './voiceInputTypes.js';

/** Keep session configuration identical across bounded connection attempts. */
export function createLiveSession(deps: LiveVoiceInputDeps): LiveSession {
  return new LiveSession({
    instructions: deps.instructions ?? LIVE_INSTRUCTIONS,
    voice: deps.voice,
    url: deps.url,
    authorization: deps.authorization,
    ...(deps.socketFactory ? { socketFactory: deps.socketFactory } : {}),
    tools: LIVE_TOOLS,
    ...(deps.settleMs !== undefined ? { settleMs: deps.settleMs } : {}),
    ...(deps.connectTimeoutMs !== undefined ? { connectTimeoutMs: deps.connectTimeoutMs } : {}),
  });
}
