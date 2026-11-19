const STORAGE_KEY = 'exec.voice.lastPersonalBot';
const MAX_ACCOUNTS = 8;

interface StoredBotEntry {
  id: string;
  atMs: number;
}

const validId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 128 && !/\p{Cc}/u.test(value);

const toMillis = (timestamp: number | undefined): number => {
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp) || timestamp <= 0) return 0;
  return timestamp < 1_000_000_000_000 ? timestamp * 1_000 : timestamp;
};

function readStore(): Record<string, StoredBotEntry> {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
    const out: Record<string, StoredBotEntry> = {};
    for (const [account, entry] of Object.entries(parsed)) {
      if (!validId(account)) continue;
      if (validId(entry)) {
        out[account] = { id: entry, atMs: 0 };
      } else if (typeof entry === 'object' && entry !== null && 'id' in entry && validId(entry.id)) {
        const atMs = 'atMs' in entry && typeof entry.atMs === 'number' && Number.isFinite(entry.atMs) ? entry.atMs : 0;
        out[account] = { id: entry.id, atMs };
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function readLastPersonalBot(accountId: string | null): string | null {
  if (!validId(accountId)) return null;
  return readStore()[accountId]?.id ?? null;
}

export function rememberLastPersonalBot(
  accountId: string | null,
  conversationId: string | null | undefined,
  atMs: number = Date.now(),
): void {
  if (!validId(accountId) || !validId(conversationId)) return;
  try {
    const entries = Object.entries(readStore()).filter(([key]) => key !== accountId);
    entries.push([accountId, { id: conversationId, atMs }]);
    const bounded = Object.fromEntries(entries.slice(-MAX_ACCOUNTS));
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(bounded));
  } catch {
    // A preference that cannot be saved is not worth an error.
  }
}

/** Resolves the account's most recently used active personal bot across Voice and typed turns. */
export function resolveDefaultPersonalBotId(
  accountId: string | null,
  bots: readonly { conversationId: string; purpose?: string | null; updatedAt?: number; archivedAt?: number | null }[],
): string | null {
  const active = bots.filter(bot => bot.purpose === 'personal' && bot.archivedAt == null);
  if (active.length === 0) return null;
  const remembered = validId(accountId) ? readStore()[accountId] : undefined;
  let best = active[0]!;
  let bestAt = Math.max(toMillis(best.updatedAt), remembered?.id === best.conversationId ? remembered.atMs : 0);
  for (let i = 1; i < active.length; i += 1) {
    const candidate = active[i]!;
    const score = Math.max(toMillis(candidate.updatedAt), remembered?.id === candidate.conversationId ? remembered.atMs : 0);
    if (score > bestAt) {
      best = candidate;
      bestAt = score;
    }
  }
  return best.conversationId;
}
