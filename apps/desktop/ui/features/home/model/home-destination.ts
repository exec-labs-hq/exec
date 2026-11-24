/** Where a prompt typed on Home goes. A bot is the default; a project is an explicit choice. */
export type HomeDestination =
  | { kind: 'project'; id: string }
  | { kind: 'bot'; id: string }
  | { kind: 'loading' }
  | { kind: 'none'; reason: 'nothing-yet' | 'choose' };

interface Bot { conversationId: string; updatedAt: number; purpose?: 'personal' | null }

export interface HomeDestinationInput {
  repositories: readonly { id: string }[];
  bots: readonly Bot[];
  /** False until the first list of bots has arrived. */
  botsLoaded: boolean;
  repositoriesLoaded: boolean;
  /** An explicit project choice. It wins while that project still exists. */
  repositoryId: string | null;
  /** An explicit bot choice. It holds while that bot is still listed. */
  botId: string | null;
}

/** The most recently active bot, which is where Home sends by default. */
export function latestBot<T extends Bot>(bots: readonly T[]): T | null {
  let latest: T | null = null;
  for (const bot of bots) {
    if (bot.purpose !== 'personal') continue;
    if (!latest || bot.updatedAt > latest.updatedAt
      || (bot.updatedAt === latest.updatedAt && bot.conversationId > latest.conversationId)) latest = bot;
  }
  return latest;
}

/**
 * The destination is always derived, never stored as a cleared value, so it cannot be left empty
 * while a bot exists. An archived or deleted bot simply drops out of the list and the next latest
 * bot takes its place.
 */
export function resolveHomeDestination(input: HomeDestinationInput): HomeDestination {
  const { repositories, repositoriesLoaded, bots, botsLoaded, repositoryId, botId } = input;
  if (repositoryId !== null && repositories.some(item => item.id === repositoryId)) {
    return { kind: 'project', id: repositoryId };
  }
  const personal = bots.filter(bot => bot.purpose === 'personal');
  const chosen = botId === null ? undefined : personal.find(bot => bot.conversationId === botId);
  const bot = chosen ?? latestBot(personal);
  if (bot) return { kind: 'bot', id: bot.conversationId };
  if (!botsLoaded || !repositoriesLoaded) return { kind: 'loading' };
  return { kind: 'none', reason: repositories.length === 0 ? 'nothing-yet' : 'choose' };
}
