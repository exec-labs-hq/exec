import {
  decodeEngineMessage,
  type EngineToCoreControl,
  type WireFrame,
  WireFrameDecoder,
} from '../protocol/engine.js';
import { EnginePlaybackError, PlaybackLifecycle } from './enginePlayback.js';
import { EngineSubscriptions } from './engineSubscriptions.js';

type ReadyMessage = Extract<EngineToCoreControl, { t: 'ready' }>;

/** Decodes one engine stdout stream and routes its protocol messages by domain. */
export class EngineInbound {
  private decoder = new WireFrameDecoder();

  constructor(
    private readonly playback: PlaybackLifecycle,
    private readonly subscriptions: EngineSubscriptions,
    private readonly handleReady: (message: ReadyMessage) => void,
  ) {}

  reset(): void {
    this.decoder = new WireFrameDecoder();
  }

  read(chunk: Buffer): WireFrame[] {
    return this.decoder.push(chunk);
  }

  handle(frame: WireFrame): void {
    const message = decodeEngineMessage(frame);
    switch (message.kind) {
      case 'frame':
        this.subscriptions.emitFrame(message.pcm);
        break;
      case 'control':
        this.handleControl(message.msg);
        break;
      case 'malformed':
        this.subscriptions.emitError(new Error(`engine sent malformed message: ${message.detail}`));
        break;
    }
  }

  private handleControl(message: EngineToCoreControl): void {
    switch (message.t) {
      case 'ready':
        this.handleReady(message);
        break;
      case 'played':
        this.playback.resolve(message);
        break;
      case 'error': {
        const error =
          !('generation' in message)
            ? new Error(`engine: ${message.message}`)
            : new EnginePlaybackError(message.id, message.message);
        if ('generation' in message) this.playback.reject(message, error);
        this.subscriptions.emitError(error);
        break;
      }
      case 'event':
        this.subscriptions.emitEvent({
          kind: message.kind,
          confidence: message.confidence,
          echo: {
            mic_rms: message.mic_rms,
            far_rms: message.far_rms,
            aec_rms: message.aec_rms,
            echo_correlation: message.echo_correlation,
          },
        });
        break;
      case 'devices':
        this.subscriptions.emitDevices({ input: message.input, output: message.output });
        break;
      case 'metrics': {
        const { t: _type, ...metrics } = message;
        this.subscriptions.emitMetrics(metrics);
        break;
      }
    }
  }
}
