export interface RangeChunk {
  from: number;
  to: number;
}

export function splitRange(begin: number, end: number, max: number): RangeChunk[] {
  if (end <= begin || max <= 0) return [];
  const chunks: RangeChunk[] = [];
  for (let from = begin; from < end; from += max) {
    chunks.push({ from, to: Math.min(end, from + max) });
  }
  return chunks;
}
