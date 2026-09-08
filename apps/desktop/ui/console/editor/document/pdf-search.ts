/**
 * Finding text across a document.
 *
 * Search runs over extracted page strings rather than over the rendered text
 * layer, because a person searching expects to find a match on page 90 of a
 * document they have only scrolled to page 2 of. The layer only exists for pages
 * that have been on screen; the strings exist for any page that has been asked
 * for.
 *
 * Matching is case-insensitive and whitespace-normalised. PDF text extraction
 * splits words across items and inserts layout whitespace that a person never
 * sees, so a literal search for "annual report" fails on a document that plainly
 * contains it. Normalising both sides is what makes search find what is on the
 * page rather than what is in the file.
 *
 * Normalisation carries an index map, so a hit found in the normalised text can
 * be pointed at the exact characters that produced it. Without that map the only
 * honest thing a search could do is move to a page and leave the person to find
 * the match themselves, which is not what a find bar promises.
 */

export interface SearchHit {
  pageNumber: number;
  /** Offset into the normalised page text. Used for ordering. */
  index: number;
  /** Half-open range in the original page text, for marking the page. */
  start: number;
  end: number;
}

/** Normalised text, and where each of its characters came from. */
export interface Normalized {
  text: string;
  /**
   * `map[i]` is the index in the original string of normalised character `i`.
   *
   * Runs of whitespace collapse to one character, so this is not the identity
   * and cannot be assumed to be. It has one extra entry at the end holding the
   * original length, so the end of a match at the end of the text still maps.
   */
  map: number[];
}

/**
 * Collapses runs of whitespace and lowercases, recording where everything came
 * from.
 *
 * The map is the whole point. Collapsing is what makes matching work across the
 * layout whitespace extraction invents, and the map is what makes the result
 * still addressable in the original text afterwards.
 */
export function normalize(value: string): Normalized {
  let text = '';
  const map: number[] = [];
  let inWhitespace = false;

  for (let index = 0; index < value.length; index += 1) {
    const character = value[index] as string;
    if (/\s/.test(character)) {
      // The first character of a run stands for the whole run, so a match that
      // spans it points at where that whitespace actually began.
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

/** The query, normalised the same way, with no positions to track. */
function normalizeQuery(value: string): string {
  return value.replace(/\s+/g, ' ').toLowerCase().trim();
}

/** Every occurrence of `query` in one page's text. */
export function findInPage(pageText: string, query: string, pageNumber: number): SearchHit[] {
  const needle = normalizeQuery(query);
  if (needle.length === 0) return [];

  const { text: haystack, map } = normalize(pageText);
  const hits: SearchHit[] = [];
  let index = haystack.indexOf(needle);
  while (index !== -1) {
    hits.push({
      pageNumber,
      index,
      start: map[index] ?? 0,
      end: map[index + needle.length] ?? pageText.length,
    });
    // Advance by the whole match. Overlapping matches of the same query are not
    // distinct results to a person reading the page.
    index = haystack.indexOf(needle, index + needle.length);
  }
  return hits;
}

/**
 * Which hit to move to from the current one.
 *
 * Wraps in both directions, because a document has no natural end for a search:
 * stopping at the last hit would make a person believe there were no more.
 */
export function stepHit(current: number, total: number, direction: 1 | -1): number {
  if (total === 0) return -1;
  return (current + direction + total) % total;
}
