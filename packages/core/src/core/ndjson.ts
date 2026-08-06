/** Incrementally split an NDJSON stream without accepting blank frames. */
export class NdjsonSplitter {
  private buffer = '';

  push(chunk: string | Buffer): string[] {
    this.buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    const lines = this.buffer.split('\n');
    this.buffer = lines.pop() ?? '';
    return lines.map((line) => line.trim()).filter(Boolean);
  }
}
