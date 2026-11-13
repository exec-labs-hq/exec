import { rms } from './level.js';
import type { LiveSession } from './LiveSession.js';
import type { RealtimeSocket } from '../realtime/socket.js';
import { audioFrame, LIVE_BYTES_PER_MS } from './protocol.js';

/** A socket this far behind cannot keep up; never silently lose part of the request. */
const MAX_UPLINK_BUFFERED_BYTES = 1 << 20;

export function writeInputAudio(socket: RealtimeSocket | null, pcm: Buffer): boolean {
  if (!socket || socket.bufferedAmount > MAX_UPLINK_BUFFERED_BYTES) return false;
  try {
    socket.send(audioFrame(pcm));
    return true;
  } catch {
    return false;
  }
}

/** Account for speech accepted by the bounded uplink, never for discarded pre-connect input. */
export class LiveUplink {
  private bytes = 0;
  private loudest = 0;
  private capturedEnd: number | null = null;

  constructor(private readonly onFailure: () => void) {}
  /** Last microphone sample on the session input timeline; generated turn-ending silence is excluded. */
  get capturedEndMs(): number | null { return this.capturedEnd; }

  send(session: LiveSession, pcm: Buffer): boolean {
    if (!session.sendAudio(pcm)) { this.onFailure(); return false; }
    this.capturedEnd = session.sentAudioMs;
    this.bytes += pcm.length;
    this.loudest = Math.max(this.loudest, rms(pcm));
    return true;
  }

  finish(): string {
    const diagnostic = `audio accepted ${Math.round(this.bytes / LIVE_BYTES_PER_MS / 1000)}s, loudest ${Math.round(this.loudest)}`;
    this.bytes = 0;
    this.loudest = 0;
    this.capturedEnd = null;
    return diagnostic;
  }
}
