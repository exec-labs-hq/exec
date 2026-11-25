import type { SessionReadyResult } from '../../../../../../packages/core/src/harness-host/protocol.js';

/** Chat and prompt context captured when Voice starts from the Editor. */
export interface VoiceChatTarget {
  accountId: string;
  threadId?: string;
  editorId?: string;
  repositoryId: string;
  repositoryName: string;
  selectionRevision: number;
  context: string;
  ready: SessionReadyResult;
}

export type PrepareVoiceChat = () => Promise<{ target: VoiceChatTarget; isCurrent: () => boolean }>;
