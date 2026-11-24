/** Stdin framing and the early-message/close handoff have one owner. */
import { createInterface } from 'node:readline';
import { VOICE_INPUT_PROTOCOL_VERSION, parseHostToVoiceInput, type HostToVoiceInput } from './protocol.js';
import type { Runtime } from './hostTypes.js';
import type { VoxAccessTokenHolder } from './accessToken.js';

interface InputPorts {
  accessToken: VoxAccessTokenHolder;
  getRuntime(): Runtime | null;
  dispatch(active: Runtime, message: HostToVoiceInput): void;
  shutdown(active: Runtime): Promise<void>;
  clearAuthentication(): Promise<void>;
  /** Sign-in or sign-out just changed, so anything that depends on it must be re-checked. */
  onAuthChanged?(): void;
  fatal(message: string): void;
  diag(message: string): void;
}

export function attachHostInput(ports: InputPorts): { ready(active: Runtime): void } {
  let stdinClosedEarly = false;
  const pending: HostToVoiceInput[] = [];
  let retiring: Promise<void> | null = null;
  let failed = false;
  const flush = (): void => {
    const active = ports.getRuntime();
    if (!active || retiring || failed) return;
    for (const message of pending.splice(0)) ports.dispatch(active, message);
  };
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity, terminal: false });

  input.on('line', (raw) => {
    const line = raw.trim();
    if (line.length === 0) return;

    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      ports.diag('ignoring non-JSON stdin line');
      return;
    }

    const message = parseHostToVoiceInput(value);
    if (!message) {
      ports.diag('ignoring invalid host message');
      return;
    }
    if (message.t === 'hello') {
      if (message.v !== VOICE_INPUT_PROTOCOL_VERSION) {
        ports.fatal(`protocol version mismatch: host v${message.v}, voice input v${VOICE_INPUT_PROTOCOL_VERSION}`);
      }
      return;
    }
    if (message.t === 'auth_session') {
      ports.accessToken.update(message.access_token, message.expires_at, message.generation);
      ports.onAuthChanged?.();
      return;
    }
    if (message.t === 'auth_cleared') {
      ports.accessToken.clear();
      ports.onAuthChanged?.();
      const wakePref = pending.filter((m) => m.t === 'set_wake_listening').slice(-1);
      pending.length = 0;
      pending.push(...wakePref);
      const previous = retiring;
      const closing = ports.clearAuthentication();
      const timer = setTimeout(() => { failed = true; ports.fatal('Voice did not stop after signing out.'); }, 25_000);
      retiring = Promise.all([previous, closing]).then(() => {
        clearTimeout(timer);
        if (retiring !== barrier) return;
        retiring = null;
        flush();
      }, () => {
        failed = true;
        clearTimeout(timer);
        ports.fatal('Voice could not stop after signing out.');
      });
      const barrier = retiring;
      return;
    }
    if (failed) return;
    if (!ports.getRuntime() || retiring) {
      if (pending.length >= 64) {
        ports.fatal('Too many voice commands are waiting.');
        return;
      }
      pending.push(message);
      return;
    }
    ports.dispatch(ports.getRuntime()!, message);
  });

  input.on('close', () => {
    if (!ports.getRuntime()) {
      stdinClosedEarly = true;
      return;
    }
    void ports.shutdown(ports.getRuntime()!);
  });

  return { ready(active) {
    flush();
    if (stdinClosedEarly) void ports.shutdown(active);
  } };
}
