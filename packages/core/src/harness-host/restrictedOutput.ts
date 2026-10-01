import type { HarnessEvent } from './protocol.js';

/** Fixed below the protocol frame cap, so one response cannot exhaust the pipe. */
export const MAX_RESTRICTED_OUTPUT_BYTES = 16 * 1024;

/** Host-owned capture for a single tool-free turn. It never stores deltas. */
export class RestrictedOutput {
  private text: string | null = null;
  private completed = false;
  private invalid = false;

  begin(): void {
    this.text = null;
    this.completed = false;
    this.invalid = false;
  }

  observe(event: HarnessEvent, turnActive: boolean): void {
    if (!turnActive) return;
    if (event.kind === 'message_completed') {
      if (Buffer.byteLength(event.text, 'utf8') > MAX_RESTRICTED_OUTPUT_BYTES) {
        this.invalid = true;
        this.text = null;
      } else if (!this.invalid) {
        this.text = event.text;
      }
      return;
    }
    if (event.kind === 'activity' || event.kind === 'approval_request' || event.kind === 'question') {
      this.invalid = true;
      this.text = null;
      return;
    }
    if (event.kind === 'turn' && event.status !== 'started') {
      this.completed = event.status === 'completed';
      if (!this.completed) this.text = null;
    }
  }

  read(): string | null {
    return this.completed && !this.invalid ? this.text : null;
  }
}
