import { setTimeout, clearTimeout } from "node:timers";
import { CoalescedWriter } from "./coalesced-writer";

/** A derived thumbnail never owns or delays the durable text save. */
export class PreviewJob {
  private timer?: ReturnType<typeof setTimeout>;
  private active?: Promise<void>;
  private closed = false;
  private readonly writer: CoalescedWriter;

  constructor(render: () => Promise<void>) {
    this.writer = new CoalescedWriter(async () => {
      if (!this.closed) await render();
    });
  }

  schedule() {
    if (this.closed) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      void this.flush().catch(() => this.failed());
    }, 500);
  }

  flush(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.closed) return Promise.resolve();
    const current = this.writer.request();
    this.active = current;
    const finished = () => {
      if (this.active === current) this.active = undefined;
    };
    void current.then(finished, finished);
    return current;
  }

  async close() {
    this.closed = true;
    clearTimeout(this.timer);
    this.timer = undefined;
    await this.active?.catch(() => this.failed());
  }

  private failed() {
    console.error("Canvas preview could not refresh.");
  }
}
