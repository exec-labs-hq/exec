/** Mirrors native fs/read.rs: case-sensitive byte matches in 256 KiB scan windows. */
export function searchLargeFile(content: string, args: Record<string, unknown>) {
  const query = Buffer.from(String(args.query ?? ''));
  if (!query.length || query.length > 1024) {
    throw { code: 'invalid_input', message: 'Enter a search term up to 1,024 characters.', retryable: false };
  }
  const bytes = Buffer.from(content);
  const limit = Math.min(100, Math.max(1, Number(args.limit ?? 50)));
  let absolute = Math.min(bytes.length, Math.max(0, Number(args.cursor ?? 0)));
  let carry = Buffer.alloc(0);
  const matches: Array<{ offset: number; preview: string }> = [];
  while (absolute < bytes.length && matches.length < limit) {
    const chunk = bytes.subarray(absolute, absolute + 256 * 1024);
    const window = Buffer.concat([carry, chunk]);
    let from = 0;
    while (matches.length < limit) {
      const index = window.indexOf(query, from);
      if (index < 0) break;
      matches.push({
        offset: absolute - carry.length + index,
        preview: window.subarray(Math.max(0, index - 80), index + query.length + 80)
          .toString('utf8').replace(/[\r\n]/g, ' '),
      });
      from = index + 1;
    }
    absolute += chunk.length;
    carry = window.subarray(window.length - Math.min(query.length - 1, window.length));
  }
  return { matches, nextCursor: absolute < bytes.length ? absolute : null };
}
