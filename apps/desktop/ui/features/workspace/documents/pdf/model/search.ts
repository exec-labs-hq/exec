export interface SearchHit {
  pageNumber: number;
  index: number;
  start: number;
  end: number;
}

export interface Normalized {
  text: string;
  map: number[];
}

export function normalize(value: string): Normalized {
  let text = '';
  const map: number[] = [];
  let inWhitespace = false;
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index] as string;
    if (/\s/.test(character)) {
      if (!inWhitespace) {
        text += ' ';
        map.push(index);
        inWhitespace = true;
      }
      continue;
    }
    inWhitespace = false;
    text += character.toLowerCase();
    map.push(index);
  }
  map.push(value.length);
  return { text, map };
}

function normalizeQuery(value: string): string {
  return value.replace(/\s+/g, ' ').toLowerCase().trim();
}

export function findInPage(pageText: string, query: string, pageNumber: number): SearchHit[] {
  const needle = normalizeQuery(query);
  if (needle.length === 0) return [];
  const { text, map } = normalize(pageText);
  const hits: SearchHit[] = [];
  let index = text.indexOf(needle);
  while (index !== -1) {
    hits.push({
      pageNumber,
      index,
      start: map[index] ?? 0,
      end: map[index + needle.length] ?? pageText.length,
    });
    index = text.indexOf(needle, index + needle.length);
  }
  return hits;
}

export function stepHit(current: number, total: number, direction: 1 | -1): number {
  if (total === 0) return -1;
  return (current + direction + total) % total;
}
