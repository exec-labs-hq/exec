import type { EchoMetrics, EngineMetrics } from '../protocol/engine.js';

/** A perception event forwarded from the engine. */
export interface EngineEvent {
  kind: 'speech_start' | 'speech_end' | 'turn_end';
  confidence?: number;
  echo?: EchoMetrics;
}

/** The audio devices the engine opened. */
export interface EngineDevices {
  input: string;
  output: string;
}

/** Owns listener lifecycles and derives the bounded outbound-drop advisory. */
export class EngineSubscriptions {
  private readonly frameCallbacks = new Set<(pcm: Buffer) => void>();
  private readonly eventCallbacks = new Set<(event: EngineEvent) => void>();
  private readonly errorCallbacks = new Set<(error: Error) => void>();
  private readonly devicesCallbacks = new Set<(devices: EngineDevices) => void>();
  private readonly metricsCallbacks = new Set<(metrics: EngineMetrics) => void>();
  private lastOutboundDrops = 0;
  private outboundDropStreak = 0;
  private outputDegraded = false;

  onFrame(callback: (pcm: Buffer) => void): () => void {
    this.frameCallbacks.add(callback);
    return () => this.frameCallbacks.delete(callback);
  }

  onEvent(callback: (event: EngineEvent) => void): () => void {
    this.eventCallbacks.add(callback);
    return () => this.eventCallbacks.delete(callback);
  }

  onError(callback: (error: Error) => void): () => void {
    this.errorCallbacks.add(callback);
    return () => this.errorCallbacks.delete(callback);
  }

  onDevices(callback: (devices: EngineDevices) => void): () => void {
    this.devicesCallbacks.add(callback);
    return () => this.devicesCallbacks.delete(callback);
  }

  onMetrics(callback: (metrics: EngineMetrics) => void): () => void {
    this.metricsCallbacks.add(callback);
    return () => this.metricsCallbacks.delete(callback);
  }

  emitFrame(pcm: Buffer): void {
    for (const callback of this.frameCallbacks) callback(pcm);
  }

  emitEvent(event: EngineEvent): void {
    for (const callback of this.eventCallbacks) callback(event);
  }

  emitError(error: Error): void {
    for (const callback of this.errorCallbacks) callback(error);
  }

  emitDevices(devices: EngineDevices): void {
    for (const callback of this.devicesCallbacks) callback(devices);
  }

  emitMetrics(metrics: EngineMetrics): void {
    const drops = metrics.outbound_drops;
    if (drops !== undefined) {
      if (drops > this.lastOutboundDrops) {
        this.outboundDropStreak += 1;
        if (this.outboundDropStreak >= 3 && !this.outputDegraded) {
          this.outputDegraded = true;
          this.emitError(new Error('Audio service output is persistently backpressured.'));
        }
      } else {
        this.outboundDropStreak = 0;
        this.outputDegraded = false;
      }
      this.lastOutboundDrops = drops;
    }
    for (const callback of this.metricsCallbacks) callback(metrics);
  }
}
