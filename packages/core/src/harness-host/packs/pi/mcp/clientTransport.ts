/** MCP SDK framing over Exec's existing, physically owned child process. */
import { JSONRPCMessageSchema, type JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { ChildProcessChannel, type ChildProcessChannelOptions } from '../../../transport/childProcessChannel.js';
import type { JsonRpcChannel } from '../../../transport/jsonRpc.js';

export const MAX_MCP_MESSAGE_BYTES = 1_048_576;
export interface PiMcpChannel extends JsonRpcChannel { close(graceMs?: number): Promise<void> }
export type PiMcpChannelFactory = (options: ChildProcessChannelOptions) => PiMcpChannel;

export class PiMcpTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;
  private channel?: PiMcpChannel;
  private closed = false;
  private ownedClosed = false;
  private closeAttempt?: Promise<void>;

  constructor(
    private readonly options: ChildProcessChannelOptions,
    private readonly createChannel: PiMcpChannelFactory = (options) => new ChildProcessChannel(options),
  ) {}

  async start(): Promise<void> {
    if (this.channel || this.closed) throw new Error('Exec tools have already started or stopped.');
    this.channel = this.createChannel(this.options);
    this.channel.onExit(() => this.finish());
    this.channel.onLine((line) => {
      if (this.closed || !line.trim()) return;
      try {
        if (Buffer.byteLength(line) > MAX_MCP_MESSAGE_BYTES) throw new Error();
        this.onmessage?.(JSONRPCMessageSchema.parse(JSON.parse(line)));
      } catch {
        this.onerror?.(new Error('Exec returned an invalid tool response.'));
        void this.close();
      }
    });
  }

  async send(message: JSONRPCMessage): Promise<void> {
    if (!this.channel || this.closed) throw new Error('Exec tools are disconnected.');
    const line = JSON.stringify(message);
    if (Buffer.byteLength(line) > MAX_MCP_MESSAGE_BYTES) throw new Error('The tool request is too large.');
    this.channel.write(`${line}\n`);
  }

  /** SDK initialization invokes close without awaiting it. Physical ownership stays here. */
  async close(): Promise<void> {
    this.finish();
    void this.closeOwned().catch(() => undefined);
  }

  closeOwned(): Promise<void> {
    this.finish();
    if (this.ownedClosed) return Promise.resolve();
    if (this.closeAttempt) return this.closeAttempt;
    const attempt = (this.channel?.close() ?? Promise.resolve()).then(() => {
      this.ownedClosed = true;
    }).finally(() => {
      if (this.closeAttempt === attempt) this.closeAttempt = undefined;
    });
    this.closeAttempt = attempt;
    return attempt;
  }

  private finish(): void {
    if (this.closed) return;
    this.closed = true;
    this.onclose?.();
  }
}
