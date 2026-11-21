const SEARCH_URL = 'https://www.google.com/search?q=';

/** `localhost`, an IPv4 address or a dotted name, each optionally with a port, a path, a query or a fragment. */
const LOOKS_LIKE_HOST = /^(?:localhost|\d{1,3}(?:\.\d{1,3}){3}|[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+)(?::\d{1,5})?(?:[/?#]\S*)?$/i;

/**
 * What the address bar sends to the page for whatever the person typed: a web address stays an
 * address, anything else (a word, a question) is searched for, as in any browser. Native then
 * only ever receives something it can load, and keeps its strict check for agent navigation.
 */
export function resolveAddress(input: string): string {
  const text = input.trim();
  if (!text) return text;
  if (/^(?:https?|about):/i.test(text)) return text;
  if (!/\s/.test(text) && LOOKS_LIKE_HOST.test(text)) return text;
  return SEARCH_URL + encodeURIComponent(text);
}
