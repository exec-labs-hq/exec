/**
 * Test doubles for the spoken-conversation tests: a switchboard that hands out fake sockets which
 * behave like the service, and a fake audio engine. No network, no key, no microphone.
 */
import { afterEach } from 'node:test';
import { LiveVoiceInput, type LiveVoiceInputDeps } from '../../src/voice/live/LiveVoiceInput.js';
import type { BackendTask } from '../../src/voice/live/LiveCall.js';
import type { AudioSubstrate } from '../../src/voice/realtime/audioSubstrate.js';
import { FakeRealtimeSocket } from '../../src/voice/realtime/socket.js';

export const tick = (ms = 20) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class FakeEngine implements AudioSubstrate {
  frames: Array<(pcm: Buffer) => void> = [];
  speechStarts: Array<() => void> = [];
  speechEnds: Array<() => void> = [];
  played: Buffer[] = [];
  flushes = 0;
  onFrame(cb: (pcm: Buffer) => void) {
    this.frames.push(cb);
    return () => { this.frames = this.frames.filter((f) => f !== cb); };
  }
  onSpeechStart(cb: () => void) {
    this.speechStarts.push(cb);
    return () => { this.speechStarts = this.speechStarts.filter((f) => f !== cb); };
  }
  onSpeechEnd(cb: () => void) {
    this.speechEnds.push(cb);
    return () => { this.speechEnds = this.speechEnds.filter((f) => f !== cb); };
  }
  play(pcm: Buffer): void { this.played.push(pcm); }
  flush(): void { this.flushes += 1; }
  /** The microphone delivers a frame. */
  mic(pcm: Buffer): void { for (const frame of [...this.frames]) frame(pcm); }
  /** The person's voice is detected. */
  speechStart(): void { for (const cb of [...this.speechStarts]) cb(); }
  /** The person's voice stops. */
  speechEnd(): void { for (const cb of [...this.speechEnds]) cb(); }
}

/** A frame of 16-bit audio at a steady level: 0 is silence, 8000 is clearly a voice. */
export function pcm(level: number, ms = 100): Buffer {
  const out = Buffer.alloc(ms * 48);
  for (let i = 0; i + 1 < out.length; i += 2) out.writeInt16LE(i % 4 === 0 ? level : -level, i);
  return out;
}

export const heard = (delta: string, start: number) => ({
  type: 'session.input_transcript.delta', delta, start_ms: start, end_ms: start + 200,
});
/** What the voice says, as the service transcribes it: the text arrives before the sound. */
export const said = (delta: string, start: number) => ({
  type: 'session.output_transcript.delta', delta, start_ms: start, end_ms: start + 200,
});
export const asks = (id: string, offset: number) => ({
  type: 'session.delegation.created', offset_ms: offset, delegation: { id, target: 'client' },
});

const delegateEvent = (delegationId: string, event: Record<string, unknown>) => ({
  type: 'response.event', delegation_id: delegationId, event,
});

export interface ToolCallFrames {
  callId: string;
  name: string;
  args: unknown;
}

/**
 * What the service sends when the voice hands work to the delegate model and it calls functions:
 * the delegation, each call streamed in two pieces, and the end of the run. Shapes are copied from
 * a real gpt-live-1 session.
 */
export function emitToolRun(socket: FakeRealtimeSocket, calls: ToolCallFrames[], delegationId = 'd1'): void {
  socket.emit({ type: 'session.delegation.created', offset_ms: 0, delegation: { id: delegationId, target: 'responses' } });
  for (const call of calls) {
    const itemId = `fc_${call.callId}`;
    const raw = JSON.stringify(call.args);
    const item = { id: itemId, type: 'function_call', call_id: call.callId, name: call.name };
    socket.emit(delegateEvent(delegationId, { type: 'response.output_item.added', item: { ...item, arguments: '' } }));
    const middle = Math.floor(raw.length / 2);
    for (const delta of [raw.slice(0, middle), raw.slice(middle)]) {
      socket.emit(delegateEvent(delegationId, { type: 'response.function_call_arguments.delta', item_id: itemId, delta }));
    }
    socket.emit(delegateEvent(delegationId, { type: 'response.output_item.done', item: { ...item, arguments: raw, status: 'completed' } }));
  }
  socket.emit(delegateEvent(delegationId, { type: 'response.completed', response: { status: 'completed' } }));
}

/** The person asked for real work: the delegate calls `start_task` with their request. */
export const startTask = (socket: FakeRealtimeSocket, id: string, request: string): void =>
  emitToolRun(socket, [{ callId: id, name: 'start_task', args: { request } }], `run_${id}`);

export interface Switchboard {
  sockets: FakeRealtimeSocket[];
  urls: string[];
  /** Dials made so far, including ones that failed. */
  dials(): number;
  factory(url: string): FakeRealtimeSocket;
  /** Fail the next `n` dials with an error frame, as a refusal before start does. */
  failNext(n: number): void;
  /** Seconds of voice the service reports when a call ends. */
  usageSeconds: number;
  /** Whether the service answers each update; a test turns it off to answer (or refuse) one itself. */
  acknowledgeUpdates: boolean;
}

/** Hands out sockets that open, say `session.started`, and answer `session.close` like the service. */
export function switchboard(): Switchboard {
  const board: Switchboard = {
    sockets: [], urls: [], usageSeconds: 7, acknowledgeUpdates: true,
    dials: () => board.urls.length,
    failNext(n) { failures = n; },
    factory(url) {
      const socket = new FakeRealtimeSocket();
      board.urls.push(url);
      board.sockets.push(socket);
      const send = socket.send.bind(socket);
      socket.send = (data: string) => {
        send(data);
        const frame = JSON.parse(data) as { type: string; event_id?: string };
        // The service acknowledges every spoken or background update, as the API does.
        const appended = /^session\.(thinking|commentary|instructions)\.append$/.exec(frame.type);
        if (appended && board.acknowledgeUpdates) {
          setTimeout(() => socket.emit({ type: `session.${appended[1]}.appended`, client_event_id: frame.event_id }), 1);
        }
        if (frame.type === 'session.close') {
          setTimeout(() => socket.emit({ type: 'session.closed', reason: 'close_requested', usage: { seconds: board.usageSeconds } }), 1);
        }
      };
      const refuse = failures > 0;
      if (refuse) failures -= 1;
      setTimeout(() => {
        socket.open();
        socket.emit(refuse
          ? { type: 'error', error: { code: 'live_unavailable', message: 'x' } }
          : { type: 'session.started', session: { id: 'live_1' } });
      }, 1);
      return socket;
    },
  };
  let failures = 0;
  return board;
}

/** Everything sent to the service on a socket, except raw audio and the speech signal (`speechFrames`). */
export const controlFrames = (socket: FakeRealtimeSocket) =>
  socket.sentFrames().filter((f) => f.type !== 'session.input_audio.append' && !isSpeechFrame(f));

/** The client's voice-detector signal: when the person started and stopped speaking, in order. */
export const speechFrames = (socket: FakeRealtimeSocket) =>
  socket.sentFrames().filter(isSpeechFrame).map((f) => f.type === 'session.input_audio.speech_started');

const isSpeechFrame = (f: { type?: unknown }): boolean =>
  f.type === 'session.input_audio.speech_started' || f.type === 'session.input_audio.speech_stopped';

export const audioFrames = (socket: FakeRealtimeSocket) =>
  socket.sentFrames().filter((f) => f.type === 'session.input_audio.append');

/** Every call made in a test is hung up afterwards, so a failing assertion cannot leave timers running. */
const live: LiveVoiceInput[] = [];
afterEach(async () => {
  for (const input of live.splice(0)) await input.stop();
});

export function setup(overrides: Partial<LiveVoiceInputDeps> = {}) {
  const engine = new FakeEngine();
  const board = switchboard();
  const events: string[] = [];
  const requests: BackendTask[] = [];
  const input = new LiveVoiceInput({
    substrate: engine,
    url: 'wss://api.example/v1/voice/live',
    authorization: async () => 'exec-token',
    voice: 'marin',
    socketFactory: (url) => board.factory(url),
    onSessionStarted: ({ id }) => events.push(`started:${id}`),
    onSessionEnded: (_id, reason, seconds) => events.push(`ended:${reason}:${seconds}`),
    onRequest: (task) => requests.push(task),
    onSpeaking: (speaking) => events.push(speaking ? 'speaking' : 'quiet'),
    onUnavailable: () => events.push('unavailable'),
    newId: () => 'sess_1',
    idleMs: 10_000,
    tailSilenceMs: 300,
    floorGraceMs: 1,
    lineEndQuietMs: 100,
    settleMs: 5,
    retryDelayMs: 1,
    ...overrides,
  });
  input.start();
  live.push(input);
  return { input, engine, board, events, requests };
}
