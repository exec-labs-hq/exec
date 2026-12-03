import type { VoiceHistoryEntry, VoiceHistoryPageResult, VoiceHistoryQuery } from '../../ui/platform/tauri/voice-history.js';
import type { PlaywrightTauriHost } from './tauri-host.js';

const PAGE_SIZE = 40;

export interface VoiceHistoryFixture {
  enabled: boolean;
  entries: VoiceHistoryEntry[];
}

export function voiceHistoryFixturePage(
  { enabled, entries }: VoiceHistoryFixture,
  query: VoiceHistoryQuery,
): VoiceHistoryPageResult {
  const search = query.search?.toLowerCase();
  const { cursor } = query;
  const compare = (left: VoiceHistoryEntry, right: VoiceHistoryEntry) =>
    right.createdAt - left.createdAt || (left.id < right.id ? 1 : left.id === right.id ? 0 : -1);
  const matching = entries.filter((entry) => (
    (!search || entry.text.toLowerCase().includes(search))
    && (!query.kind || entry.kind === query.kind)
    && (!query.appName || entry.appName === query.appName)
    && (query.since === undefined || entry.createdAt >= query.since)
    && (!cursor || entry.createdAt < cursor.createdAt || (entry.createdAt === cursor.createdAt && entry.id < cursor.id))
  )).sort(compare);
  const page = matching.slice(0, PAGE_SIZE);
  const tail = page.at(-1);
  const apps = cursor ? null : [...new Set(entries.flatMap(({ appName }) => appName === null ? [] : [appName]))].sort();
  return {
    enabled,
    apps,
    entries: page,
    nextCursor: tail && matching.length > PAGE_SIZE ? { createdAt: tail.createdAt, id: tail.id } : null,
  };
}

export function registerVoiceHistoryHandlers(host: PlaywrightTauriHost): void {
  const history = host.state.voiceHistory;
  const authorize = (label: string, userId: unknown) => {
    if (label !== 'console') throw new Error('That is not available here.');
    const owner = host.state.ossMode ? 'user_osslocal' : host.state.fapi.userId;
    if (!host.state.fapi.signedIn || userId !== owner) throw new Error('Voice history is unavailable. Try again.');
  };
  host.registerHandler('voice_history_list', ({ userId, query }, label) => {
    authorize(label, userId);
    return voiceHistoryFixturePage(history, query as VoiceHistoryQuery);
  });
  host.registerHandler('voice_history_status', ({ userId }, label) => {
    authorize(label, userId);
    return { enabled: history.enabled, hasEntries: history.entries.length > 0 };
  });
  host.registerHandler('voice_history_set_enabled', async ({ userId, enabled }, label) => {
    authorize(label, userId);
    if (typeof enabled !== 'boolean') throw new Error('Invalid Voice history setting.');
    if (history.enabled === enabled) return;
    history.enabled = enabled;
    await host.emitTo('console', 'voice-history:changed', null);
  });
  host.registerHandler('voice_history_delete', async ({ userId, id }, label) => {
    authorize(label, userId);
    const retained = history.entries.filter((entry) => entry.id !== id);
    if (retained.length === history.entries.length) return;
    history.entries = retained;
    await host.emitTo('console', 'voice-history:changed', null);
  });
  host.registerHandler('voice_history_clear', async ({ userId }, label) => {
    authorize(label, userId);
    if (history.entries.length === 0) return;
    history.entries = [];
    await host.emitTo('console', 'voice-history:changed', null);
  });
}
