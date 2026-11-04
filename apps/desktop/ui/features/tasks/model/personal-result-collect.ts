import type { PersonalContent, PersonalResult } from './personal-types.js';

/** Every result descriptor in a projection, from top-level results and work rows. */
export function collectPersonalResults(content: readonly PersonalContent[]): PersonalResult[] {
  const out: PersonalResult[] = [];
  for (const item of content) {
    if (item.kind === 'result') out.push(item);
    else if (item.kind === 'work') for (const row of item.rows) out.push(...row.results);
  }
  return out;
}
