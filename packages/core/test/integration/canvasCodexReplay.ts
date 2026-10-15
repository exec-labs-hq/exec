import type { JsonRpcChannel } from '../../src/harness-host/transport/jsonRpc.js';

export class ReplayChannel implements JsonRpcChannel {
  readonly sent: Array<Record<string, unknown>> = [];
  readonly logs: string[] = [];
  private lineHandler: ((line: string) => void) | null = null;
  private exitHandler: ((reason: string) => void) | null = null;
  private readonly repliesByMethod = new Map<string, Record<string, unknown>>();
  /** Methods to answer with an error instead of the recorded result. */
  readonly failMethods = new Map<string, { code: number; message: string }>();
  autoReply = true;

  constructor(captures: string[][]) {
    // Map recorded replies onto the request ids the fixture used.
    const idToMethod = new Map<number, string>([
      [1, 'initialize'],
      [2, 'thread/start'],
      [3, 'model/list'],
    ]);
    for (const capture of captures) {
      for (const line of capture) {
        const frame = JSON.parse(line) as Record<string, unknown>;
        if (typeof frame.id === 'number' && frame.result !== undefined) {
          // `turn/start` also used id 3 in its own capture; disambiguate by shape.
          const result = frame.result as Record<string, unknown>;
          const method =
            'turn' in result ? 'turn/start' : (idToMethod.get(frame.id) ?? `id:${frame.id}`);
          this.repliesByMethod.set(method, result);
          // `ThreadResumeResponse` and `ThreadStartResponse` are the same shape in
          // the generated schema, so one capture serves both.
          if (method === 'thread/start') this.repliesByMethod.set('thread/resume', result);
        }
      }
    }
  }

  write(line: string): void {
    const frame = JSON.parse(line) as Record<string, unknown>;
    this.sent.push(frame);
    if (!this.autoReply) return;
    const method = frame.method as string | undefined;
    if (method === undefined || frame.id === undefined) return; // notification or reply

    const failure = this.failMethods.get(method);
    if (failure) {
      this.emitRaw({ id: frame.id, error: failure });
      return;
    }
    const result = this.repliesByMethod.get(method);
    // A method with no recorded reply gets an empty result, which is what
    // `turn/interrupt` actually returns.
    this.emitRaw({ id: frame.id, result: result ?? {} });
  }

  onLine(handler: (line: string) => void): void {
    this.lineHandler = handler;
  }
  onExit(handler: (reason: string) => void): void {
    this.exitHandler = handler;
  }
  log(message: string): void {
    this.logs.push(message);
  }

  /** Replay one recorded server line verbatim. */
  replay(line: string): void {
    this.lineHandler?.(line);
  }
  emitRaw(value: unknown): void {
    this.lineHandler?.(JSON.stringify(value));
  }
  exit(reason = 'the agent process exited (code 0)'): void {
    this.exitHandler?.(reason);
  }
  requestsFor(method: string): Array<Record<string, unknown>> {
    return this.sent.filter((frame) => frame.method === method);
  }
}
