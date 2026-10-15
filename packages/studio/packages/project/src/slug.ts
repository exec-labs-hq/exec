export function slugFromTitle(title: string): string {
  return title.normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 64)
    .replace(/-$/g, '') || 'canvas';
}

export function uniqueSlug(title: string, existing: Iterable<string>): string {
  const used = new Set(existing);
  const base = slugFromTitle(title);
  if (!used.has(base)) return base;
  for (let index = 2; index <= 100_000; index++) {
    const suffix = `-${index}`;
    const candidate = base.slice(0, 64 - suffix.length).replace(/-$/g, '') + suffix;
    if (!used.has(candidate)) return candidate;
  }
  throw new Error('Too many canvases share this title');
}
