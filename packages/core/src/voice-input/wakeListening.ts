/**
 * Listening for the wake phrase: when the engine should listen, when a wake is believed, and what
 * the person is told about it.
 */

import type { EngineConfigPatch } from '../protocol/engine.js';
import type { WakeStatus } from './protocol.js';

export const WAKE_DEBOUNCE_MS = 2_000;

export interface WakeListeningPorts {
  engine(): { config(patch: EngineConfigPatch): void } | null;
  ensureEngineStarted(): Promise<boolean>;
  supported(): boolean;
  provision(): Promise<string>;
  signedIn(): boolean;
  busy(): boolean;
  now?(): number;
  report(state: WakeStatus): void;
  onWake(): void;
  diag(message: string): void;
}

export class WakeListening {
  private wanted = false;
  private directory: string | null = null;
  private provisioning = false;
  private epoch = 0;
  private broken = false;
  private listening = false;
  private lastAcceptedAt: number | null = null;
  private reported: WakeStatus | null = null;

  constructor(private readonly ports: WakeListeningPorts) {}

  setEnabled(on: boolean): void {
    this.wanted = on;
    this.epoch += 1;
    if (on) {
      this.broken = false;
      this.provision();
    } else {
      this.provisioning = false;
    }
    this.sync();
  }

  heard(score?: number): void {
    const now = this.ports.now?.() ?? Date.now();
    const inCooldown = this.lastAcceptedAt !== null && now - this.lastAcceptedAt < WAKE_DEBOUNCE_MS;
    const ignored = !this.listening
      ? 'not listening'
      : !this.ports.signedIn()
        ? 'signed out'
        : this.ports.busy()
          ? 'busy'
          : inCooldown
            ? 'cooldown'
            : null;
    const shown = score === undefined ? 'unknown' : score.toFixed(2);
    this.ports.diag(`wake phrase heard (score ${shown}): ${ignored ? `ignored, ${ignored}` : 'accepted'}`);
    if (!ignored) {
      this.lastAcceptedAt = now;
      this.ports.onWake();
    }
  }

  failed(reason: string): void {
    this.ports.diag(`wake word unavailable (${reason})`);
    this.broken = true;
    this.sync();
  }

  sync(): void {
    const engine = this.ports.engine();
    const supported = this.ports.supported();
    const should = supported && this.wanted && this.ports.signedIn() && !this.broken && this.directory !== null;
    if (engine && should !== this.listening) {
      this.listening = should;
      if (should && this.directory !== null) {
        const activeEpoch = this.epoch;
        engine.config({ wake_model_dir: this.directory, wake_listen: true });
        void this.ports.ensureEngineStarted().then((ok) => {
          if (!ok && this.epoch === activeEpoch && this.wanted) this.failed('the audio engine did not start');
        });
      } else {
        engine.config({ wake_listen: false });
      }
    }
    this.publish(
      !supported ? 'unsupported'
        : !this.wanted || !this.ports.signedIn() ? 'off'
        : this.broken ? 'unavailable'
        : this.listening ? 'listening'
        : 'preparing',
    );
  }

  private provision(): void {
    if (this.directory !== null || this.provisioning || !this.ports.supported()) return;
    const activeEpoch = this.epoch;
    this.provisioning = true;
    this.ports.provision().then(
      (directory) => {
        if (this.epoch !== activeEpoch) return;
        this.provisioning = false;
        this.directory = directory;
        this.sync();
      },
      (error: unknown) => {
        if (this.epoch !== activeEpoch) return;
        this.provisioning = false;
        this.failed(error instanceof Error ? error.message : String(error));
      },
    );
  }

  private publish(state: WakeStatus): void {
    if (state === this.reported) return;
    this.reported = state;
    this.ports.report(state);
  }
}
