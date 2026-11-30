/** Stdin framing and the early-message/close handoff have one owner. */
import { VOICE_INPUT_PROTOCOL_VERSION, parseHostToVoiceInput, type HostToVoiceInput } from './protocol.js';
import type { Runtime } from './hostTypes.js';
import type { VoxAccessTokenHolder } from './accessToken.js';

/** Strict pre-allocation cap on a single NDJSON stdin line (comfortably above 64,000-char screen_image frames). */
export const MAX_FRAME_BYTES = 128 * 1024;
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
  const onLine = (raw: string): void => {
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
  };

  const stdin = process.stdin;
  const chunks: Buffer[] = [];
  let bufferedBytes = 0;
  let discardingOversized = false;
  let closed = false;

  const dropOversized = (): void => {
    chunks.length = 0;
    bufferedBytes = 0;
    ports.diag('dropped oversized frame');
  };

  const onData = (chunk: Buffer | string): void => {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
    let offset = 0;
    while (offset < buf.length) {
      const nl = buf.indexOf(0x0a, offset);
      if (discardingOversized) {
        if (nl === -1) return;
        discardingOversized = false;
        offset = nl + 1;
        continue;
      }
      if (nl === -1) {
        const rem = buf.length - offset;
        if (bufferedBytes + rem > MAX_FRAME_BYTES) {
          discardingOversized = true;
          dropOversized();
          return;
        }
        chunks.push(offset === 0 ? buf : buf.subarray(offset));
        bufferedBytes += rem;
        return;
      }
      const segLen = nl - offset;
      const lineEnd = nl;
      const lineStart = offset;
      offset = nl + 1;
      if (bufferedBytes + segLen > MAX_FRAME_BYTES) {
        dropOversized();
        continue;
      }
      const raw = chunks.length === 0
        ? buf.toString('utf8', lineStart, lineEnd)
        : Buffer.concat([...chunks, buf.subarray(lineStart, lineEnd)], bufferedBytes + segLen).toString('utf8');
      chunks.length = 0;
      bufferedBytes = 0;
      onLine(raw);
    }
  };

  const finishClose = (): void => {
    if (closed) return;
    closed = true;
    stdin.off('data', onData);
    stdin.off('end', onEnd);
    stdin.off('close', finishClose);
    if (!ports.getRuntime()) {
      stdinClosedEarly = true;
      return;
    }
    void ports.shutdown(ports.getRuntime()!);
  };

  const onEnd = (): void => {
    if (!discardingOversized && bufferedBytes > 0) {
      const raw = Buffer.concat(chunks, bufferedBytes).toString('utf8');
      chunks.length = 0;
      bufferedBytes = 0;
      onLine(raw);
    }
    finishClose();
  };

  stdin.on('data', onData);
  stdin.on('end', onEnd);
  stdin.on('close', finishClose);
  return { ready(active) {
    flush();
    if (stdinClosedEarly) void ports.shutdown(active);
  } };
}
