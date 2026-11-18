import { GptRealtimeHost } from '../voice/realtime/GptRealtimeHost.js';
import { RealtimeSessionManager, type RealtimeSessionRecord, type RolloverReason } from '../voice/realtime/session.js';
import type { NoiseReduction, TurnDetectionMode } from '../voice/realtime/sessionConfig.js';
import type { RealtimeCredentials } from '../voice/realtime/credentials.js';
import type { RealtimeHost, RealtimeUsage } from '../voice/realtimeHost.js';
import type { RealtimeSocketFactory } from '../voice/realtime/socket.js';
import type { AudioSubstrate } from '../voice/realtime/audioSubstrate.js';
import type { DialedDictation } from './lazyDictationBuffer.js';
import { VoiceInputRuntime } from './runtime.js';

export interface VoiceInputTranscript {
  id: string;
  realtimeSessionId: string;
  text: string;
  createdAt: number;
}

export interface VoiceInputSessionConfig {
  model: string;
  /** OpenAI voice to request. Omitted uses the server default; never a spoken-call voice. */
  voice?: string;
  turnDetection: TurnDetectionMode;
  noiseReduction: NoiseReduction;
  instructions: string;
  transcriptionLanguage?: string;
  surface: 'console' | 'ambient';
}

export interface VoiceInputSessionDeps {
  substrate: AudioSubstrate;
  credentials: RealtimeCredentials;
  config: VoiceInputSessionConfig;
  onSessionStarted(record: RealtimeSessionRecord): void;
  onSessionEnded(id: string, reason: RolloverReason): void;
  onTranscript(record: VoiceInputTranscript): void;
  onUsage?(record: RealtimeUsage & { realtimeSessionId: string; model: string; createdAt: number }): void;
  onUnavailable?(): void;
  newId(): string;
  now?(): number;
  makeHost?(): RealtimeHost;
  /** Injected in tests; the real websocket in production. */
  socketFactory?: RealtimeSocketFactory;
  muted?: boolean;
}

/**
 * Realtime voice lifecycle for task input only.
 *
 * Only final user transcripts leave this class. Assistant speech is a
 * presentation detail of the realtime provider and never becomes an Exec
 * coding response or a durable legacy message.
 */
export class VoiceInputSession implements DialedDictation {
  private readonly runtime: VoiceInputRuntime;
  private readonly manager: RealtimeSessionManager;
  private stopped = false;
  private transcriptSequence = 0;
  private recovery: Promise<void> | null = null;
  private recoveryFailures = 0;
  private readonly maxRecoveryFailures = 3;
  private unavailableReported = false;
  private authGeneration: number | undefined;
  /** The profile the server last resolved; records and usage name what actually ran. */
  private resolved: { model: string; voice: string } | null = null;

  constructor(private readonly deps: VoiceInputSessionDeps) {
    this.runtime = new VoiceInputRuntime({ substrate: deps.substrate, muted: deps.muted });
    this.manager = new RealtimeSessionManager({
      makeHost: () => this.makeHost(),
      loadState: () => ({ tasks: [], transcript: [] }),
      onSessionStarted: (record) => deps.onSessionStarted({ ...record, ...(this.resolved ?? {}), authGeneration: this.authGeneration }),
      onSessionEnded: deps.onSessionEnded,
      newId: deps.newId,
      now: deps.now ?? (() => Date.now()),
      meta: {
        provider: 'openai',
        model: deps.config.model,
        voice: deps.config.voice ?? '',
        surface: deps.config.surface,
      },
    });
  }

  async start(): Promise<void> {
    this.runtime.start();
    try {
      await this.manager.start({
        ...this.runtime.handlers(),
        onTranscript: (role, text, final) => this.handleTranscript(role, text, final),
        onUsage: (usage) => this.handleUsage(usage),
        onStateChange: (state) => {
          if ((state === 'closed' || state === 'error') && !this.stopped) {
            void this.recover(state === 'error' ? 'transport_lost' : 'secret_expiry');
          }
        },
      });
      if (this.stopped) return;
      this.runtime.setHost(this.manager.host);
    } catch (error) {
      this.runtime.stop();
      throw error;
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.runtime.stop();
    await this.manager.close();
  }

  bargeIn(): void {
    this.runtime.bargeIn();
  }

  sendAudio(pcm: Buffer): void {
    this.runtime.sendAudio(pcm);
  }

  /** The eager session holds no undelivered audio. */
  discardPending(): void {}

  setMuted(muted: boolean): void {
    this.runtime.setMuted(muted);
  }

  private handleTranscript(role: 'user' | 'assistant', text: string, final: boolean): void {
    if (role !== 'user' || !final || !text.trim()) return;
    const realtimeSessionId = this.manager.sessionId;
    if (!realtimeSessionId) return;
    this.transcriptSequence += 1;
    this.deps.onTranscript({
      realtimeSessionId,
      id: `${realtimeSessionId}:transcript:${this.transcriptSequence}`,
      text: text.slice(0, 12_000),
      createdAt: Date.now(),
    });
  }

  private handleUsage(usage: RealtimeUsage): void {
    const realtimeSessionId = this.manager.sessionId;
    if (!realtimeSessionId) return;
    this.deps.onUsage?.({
      ...usage,
      realtimeSessionId,
      model: this.resolved?.model ?? this.deps.config.model,
      createdAt: Date.now(),
    });
  }

  private async recover(reason: RolloverReason): Promise<void> {
    if (this.recovery || this.stopped) return this.recovery ?? undefined;
    this.recovery = this.recoverOnce(reason).finally(() => {
      this.recovery = null;
    });
    return this.recovery;
  }

  private async recoverOnce(reason: RolloverReason): Promise<void> {
    while (!this.stopped && this.recoveryFailures < this.maxRecoveryFailures) {
      try {
        await this.manager.rollover(reason);
        if (this.stopped) return;
        this.runtime.setHost(this.manager.host);
        this.recoveryFailures = 0;
        return;
      } catch {
        this.recoveryFailures += 1;
        if (this.recoveryFailures >= this.maxRecoveryFailures) break;
        await new Promise<void>((resolve) => setTimeout(resolve, 250 * 2 ** (this.recoveryFailures - 1)));
      }
    }
    if (!this.stopped && !this.unavailableReported) {
      this.unavailableReported = true;
      this.runtime.stop();
      this.deps.onUnavailable?.();
    }
  }

  private makeHost(): RealtimeHost {
    if (this.deps.makeHost) return this.deps.makeHost();
    const { config, credentials } = this.deps;
    return new GptRealtimeHost({
      model: config.model,
      voice: config.voice ?? '',
      turnDetection: config.turnDetection,
      noiseReduction: config.noiseReduction,
      instructions: config.instructions,
      transcriptionLanguage: config.transcriptionLanguage,
      ...(this.deps.socketFactory ? { socketFactory: this.deps.socketFactory } : {}),
      getClientSecret: async () => {
        const secret = await credentials.mint({ model: config.model, ...(config.voice ? { voice: config.voice } : {}) });
        this.authGeneration = secret.authGeneration;
        this.resolved = { model: secret.model || config.model, voice: secret.voice || (config.voice ?? '') };
        return secret;
      },
    });
  }
}
