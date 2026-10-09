/** The first heading of verified file bytes, without emphasis marks. */
export function firstHeading(content: string): string | null {
  const heading = /^#{1,6}[ \t]+(.+?)[ \t]*#*[ \t]*$/.exec(content.trimStart().split(/\r?\n/, 1)[0] ?? '')?.[1]
    ?.replace(/[*_`]/g, '').trim();
  return heading || null;
}

/** Describe verified file bytes rather than an agent's unverified completion claim. */
export function documentChangeSummary(before: string, after: string): string {
  const verb = before.trim() ? 'Updated' : 'Created';
  const heading = firstHeading(after);
  return heading && heading.length <= 100
    ? `${verb} “${heading}”.`
    : `${verb} this document.`;
}
