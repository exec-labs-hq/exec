/** What an import or sync brought in: "12 cookies, 3 passwords imported". */
export function importSummary(result: {
  cookiesImported: number;
  passwordsImported: number;
  historyImported: number;
}): string {
  const parts = [
    [result.cookiesImported, 'cookie', 'cookies'],
    [result.passwordsImported, 'password', 'passwords'],
    [result.historyImported, 'page', 'pages'],
  ] as const;
  const landed = parts
    .filter(([count]) => count > 0)
    .map(([count, one, many]) => `${count} ${count === 1 ? one : many}`);
  return landed.length > 0 ? `${landed.join(', ')} imported` : 'Nothing new to import';
}

/** The host of an address or origin, for compact rows; the input if unparsable. */
export function hostOf(address: string): string {
  try {
    return new URL(address).host || address;
  } catch {
    return address;
  }
}

/** The site name an address's icon is kept under (no port); '' if unparsable. */
export function siteOf(address: string): string {
  try {
    return new URL(address).hostname;
  } catch {
    return '';
  }
}

/** "Today 14:05", "Yesterday", or a short date, for history and password rows. */
export function formatWhen(ms: number, now: Date = new Date()): string {
  const date = new Date(ms);
  const time = date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (ms >= startOfToday) return `Today ${time}`;
  if (ms >= startOfToday - 86_400_000) return `Yesterday ${time}`;
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}
