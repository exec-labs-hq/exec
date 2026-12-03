import { invokeFinite } from './client.js';

export type VoiceHistoryKind = 'dictation' | 'voice';

export interface VoiceHistoryCursor {
  createdAt: number;
  id: string;
}

export interface VoiceHistoryEntry extends VoiceHistoryCursor {
  kind: VoiceHistoryKind;
  text: string;
  appName: string | null;
}

export interface VoiceHistoryQuery {
  search?: string;
  kind?: VoiceHistoryKind;
  since?: number;
  cursor?: VoiceHistoryCursor;
  appName?: string;
}

export interface VoiceHistoryPageResult {
  entries: VoiceHistoryEntry[];
  nextCursor: VoiceHistoryCursor | null;
  apps: string[] | null;
  enabled: boolean;
}

export const listVoiceHistory = (userId: string, query: VoiceHistoryQuery): Promise<VoiceHistoryPageResult> =>
  invokeFinite('voice_history_list', { userId, query });

export const deleteVoiceHistoryEntry = (userId: string, id: string): Promise<void> =>
  invokeFinite('voice_history_delete', { userId, id });

export interface VoiceHistoryStatus {
  enabled: boolean;
  hasEntries: boolean;
}

export const getVoiceHistoryStatus = (userId: string): Promise<VoiceHistoryStatus> =>
  invokeFinite('voice_history_status', { userId });

export const setVoiceHistoryEnabled = (userId: string, enabled: boolean): Promise<void> =>
  invokeFinite('voice_history_set_enabled', { userId, enabled });

export const clearVoiceHistory = (userId: string): Promise<void> =>
  invokeFinite('voice_history_clear', { userId });
