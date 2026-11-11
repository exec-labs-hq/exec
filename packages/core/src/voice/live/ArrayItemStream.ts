/**
 * Pulls finished items out of one array in a JSON object that is still being written.
 *
 * Why: the delegate model writes a lesson as one function call, and its arguments arrive a few
 * characters at a time. Waiting for the closing brace would make the person wait for the whole
 * lesson before hearing the first sentence. This watches the stream and hands over each step the
 * moment it is complete, so the first sentence can be spoken while the rest is still being written.
 * How it fits: `ToolCalls` feeds it the `explain` arguments and plays what comes out.
 *
 * Plain English: "here is step one" arrives while the model is still thinking about step three.
 */

export class ArrayItemStream {
  private text = '';
  private pos = 0;
  private depth = 0;
  private inString = false;
  private escaped = false;
  private stringStart = -1;
  /** The last string seen as a key of the top-level object, once its colon has been read. */
  private key: string | null = null;
  private colon = false;
  private inTarget = false;
  private itemStart = -1;

  constructor(private readonly target: string) {}

  /** Add the next piece of the object. Returns the items that became complete, in order. */
  push(delta: string): unknown[] {
    this.text += delta;
    const finished: unknown[] = [];
    for (; this.pos < this.text.length; this.pos += 1) {
      const c = this.text[this.pos];
      if (this.inString) {
        this.readString(c as string);
        continue;
      }
      switch (c) {
        case '"':
          this.inString = true;
          this.stringStart = this.pos;
          break;
        case ':':
          if (this.depth === 1 && this.key !== null) this.colon = true;
          break;
        case ',':
          if (this.depth === 1) {
            this.key = null;
            this.colon = false;
          }
          break;
        case '[':
          if (this.depth === 1 && this.colon && this.key === this.target) this.inTarget = true;
          this.depth += 1;
          break;
        case '{':
          this.depth += 1;
          if (this.inTarget && this.depth === 3) this.itemStart = this.pos;
          break;
        case '}':
          this.depth -= 1;
          if (this.inTarget && this.depth === 2 && this.itemStart >= 0) {
            const item = this.parse(this.text.slice(this.itemStart, this.pos + 1));
            if (item !== undefined) finished.push(item);
            this.itemStart = -1;
          }
          break;
        case ']':
          this.depth -= 1;
          if (this.inTarget && this.depth === 1) this.inTarget = false;
          break;
        default:
          break;
      }
    }
    return finished;
  }

  private readString(c: string): void {
    if (this.escaped) {
      this.escaped = false;
    } else if (c === '\\') {
      this.escaped = true;
    } else if (c === '"') {
      this.inString = false;
      // A string at the top level before any colon is a key. After the colon it is a value.
      if (this.depth === 1 && !this.colon) this.key = this.text.slice(this.stringStart + 1, this.pos);
    }
  }

  private parse(raw: string): unknown {
    try {
      return JSON.parse(raw);
    } catch {
      return undefined;
    }
  }
}
