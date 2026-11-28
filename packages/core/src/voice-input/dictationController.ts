/**
 * One dictation take at a time: the microphone, the relay and the answer to the desktop.
 *
 * Why: the desktop decides when a take starts and ends (key down, key up, the time cap); this
 * decides everything that must hold true meanwhile. The microphone is open only for a take, audio
 * leaves in 100ms chunks while the key is held so the transcript is nearly done at release, and
 * the audio of a take that failed is kept (bounded) so Retry can send it again.
 * How it fits: `hostCommands` calls start, stop, cancel and retry; frames come from the engine;
 * `DictationClient` is the relay socket. Every take ends in exactly one `dictation_result` or
 * `dictation_failed` naming it, unless it was cancelled.
 */

import type { DictationClient, TakeHandlers } from './dictationClient.js';
import type { DictationFailure } from './dictationProtocol.js';
import type { VoiceInputToHost } from './protocol.js';

/** Engine frames are 20ms; five make the 100ms chunks the relay and the model are fed. */
const CHUNK_BYTES = 4_800;
/** The desktop stops a take at two minutes. This is the host's own backstop, a little later. */
export const HOST_TAKE_CAP_MS = 125_000;
/** 24 kHz mono 16-bit, the engine's capture format. */
const BYTES_PER_SECOND = 48_000;
/** No more audio than the cap can hold is ever kept or sent, however long frames keep arriving. */
const MAX_TAKE_BYTES = (HOST_TAKE_CAP_MS / 1000) * BYTES_PER_SECOND;

export interface DictationControllerDeps {
  client: Pick<DictationClient, 'startTake' | 'audio' | 'endTake' | 'cancelTake' | 'close'>;
  /** Subscribe to microphone frames. Frames only flow while the microphone is open. */
  frames(callback: (pcm: Buffer) => void): () => void;
  /** Open or close the microphone for dictation. Returns false when the engine cannot run. */
  mic(open: boolean): boolean;
  send(message: VoiceInputToHost): void;
  log(message: string): void;
  capMs?: number;
}

interface Take {
  id: string;
  language: string | undefined;
  capturing: boolean;
  pending: Buffer[];
  pendingBytes: number;
  /** Everything sent, kept for Retry. */
  sent: Buffer[];
  sentBytes: number;
  cap: ReturnType<typeof setTimeout> | null;
}

export class DictationController {
  private take: Take | null = null;
  private failed: Pick<Take, 'id' | 'language' | 'sent'> | null = null;
  private readonly unsubscribe: () => void;

  constructor(private readonly deps: DictationControllerDeps) {
    this.unsubscribe = deps.frames((pcm) => this.onFrame(pcm));
  }

  start(id: string, language: string | undefined): void {
    this.drop();
    this.failed = null;
    if (!this.deps.mic(true)) {
      this.deps.send({ t: 'dictation_failed', take_id: id, reason: 'mic' });
      return;
    }
    const take = this.begin(id, language, true);
    take.cap = setTimeout(() => {
      this.deps.log('dictation take reached the host time cap');
      this.stop(id);
    }, this.deps.capMs ?? HOST_TAKE_CAP_MS);
    take.cap.unref?.();
    this.deps.client.startTake(id, language, this.handlers(take));
  }

  stop(id: string): void {
    const take = this.take;
    if (take === null || take.id !== id || !take.capturing) return;
    this.flush(take);
    this.release(take);
    this.deps.client.endTake();
  }

  /** Drop the take being captured, with no result. */
  cancel(): void {
    this.drop();
    this.failed = null;
  }

  /** Send a failed take's audio again. Answers with a failure when there is nothing to send. */
  retry(id: string): void {
    const kept = this.failed;
    this.drop();
    if (kept === null || kept.id !== id) {
      this.deps.send({ t: 'dictation_failed', take_id: id, reason: 'upstream' });
      return;
    }
    this.failed = null;
    const take = this.begin(id, kept.language, false);
    take.sent = kept.sent;
    this.deps.client.startTake(id, kept.language, this.handlers(take));
    for (const chunk of kept.sent) this.deps.client.audio(chunk);
    this.deps.client.endTake();
  }

  dispose(): void {
    this.cancel();
    this.unsubscribe();
    this.deps.client.close();
  }

  private begin(id: string, language: string | undefined, capturing: boolean): Take {
    const take: Take = { id, language, capturing, pending: [], pendingBytes: 0, sent: [], sentBytes: 0, cap: null };
    this.take = take;
    return take;
  }

  private onFrame(pcm: Buffer): void {
    const take = this.take;
    if (take === null || !take.capturing) return;
    if (take.sentBytes + take.pendingBytes + pcm.length > MAX_TAKE_BYTES) return;
    take.pending.push(pcm);
    take.pendingBytes += pcm.length;
    if (take.pendingBytes >= CHUNK_BYTES) this.flush(take);
  }

  private flush(take: Take): void {
    if (take.pendingBytes === 0) return;
    const chunk = Buffer.concat(take.pending, take.pendingBytes);
    take.pending = [];
    take.pendingBytes = 0;
    take.sent.push(chunk);
    take.sentBytes += chunk.length;
    this.deps.client.audio(chunk);
  }

  /** Close the microphone and the cap timer: called once, however the capture ends. */
  private release(take: Take): void {
    if (!take.capturing) return;
    take.capturing = false;
    if (take.cap !== null) clearTimeout(take.cap);
    take.cap = null;
    this.deps.mic(false);
  }

  private drop(): void {
    const take = this.take;
    if (take === null) return;
    this.take = null;
    this.release(take);
    this.deps.client.cancelTake();
  }

  private handlers(take: Take): TakeHandlers {
    return {
      onFinal: (text) => {
        if (this.take !== take) return;
        this.take = null;
        this.deps.send({ t: 'dictation_result', take_id: take.id, text });
      },
      onFailed: (reason: DictationFailure) => {
        if (this.take !== take) return;
        this.take = null;
        this.release(take);
        if (take.pendingBytes > 0) take.sent.push(Buffer.concat(take.pending, take.pendingBytes));
        take.pending = [];
        take.pendingBytes = 0;
        this.failed = { id: take.id, language: take.language, sent: take.sent };
        this.deps.send({ t: 'dictation_failed', take_id: take.id, reason });
      },
    };
  }
}
