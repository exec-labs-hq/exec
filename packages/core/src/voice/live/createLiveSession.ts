import { liveInstructions } from './instructions.js';
import { LiveSession } from './LiveSession.js';
import { LIVE_TOOLS } from './tools.js';
import type { LiveVoiceInputDeps } from './voiceInputTypes.js';

/** Keep session configuration identical across bounded connection attempts. */
export function createLiveSession(deps: LiveVoiceInputDeps): LiveSession {
  return new LiveSession({
    instructions: deps.instructions ?? liveInstructions(deps.voice),
    voice: deps.voice,
    get url() { return deps.url; },
    authorization: deps.authorization,
    ...(deps.socketFactory ? { socketFactory: deps.socketFactory } : {}),
    tools: LIVE_TOOLS,
    ...(deps.settleMs !== undefined ? { settleMs: deps.settleMs } : {}),
    ...(deps.connectTimeoutMs !== undefined ? { connectTimeoutMs: deps.connectTimeoutMs } : {}),
  });
}
